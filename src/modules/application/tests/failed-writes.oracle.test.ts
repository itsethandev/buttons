/*
 * This oracle owns what a failed application leaves behind, checked on the report and the project
 * after every attempt.
 *
 * ```ts
 * apply(plan); // second write fails → 1 file written, .buttons.json not saved
 * apply(freshPlan); // → writes the rest, then saves .buttons.json
 * ```
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Effect, Schema } from "effect";
import * as fc from "fast-check";

import { snapshot } from "../../../../tests/shared/fixtures.ts";
import { nodeApplicationFileSystem } from "../adapters.ts";
import { ApplicationError, applyPlan, OperationError } from "../index.ts";
import { setup } from "./application-fixtures.ts";

interface Attempt {
  readonly status: string;
  readonly written: number;
  readonly saved: boolean;
  /** The report names exactly the files this attempt wrote and the ones it still owes. */
  readonly accurate: boolean;
}
const guides = ["docs/a.md", "docs/deep/b.md", "c.md"];
const fileCount = guides.length + 1;

function failingAt(position: number) {
  let writes = 0;
  return {
    ...nodeApplicationFileSystem,
    writeFile: (...write: Parameters<typeof nodeApplicationFileSystem.writeFile>) => {
      writes += 1;
      return writes > position
        ? Effect.fail(new OperationError({ detail: "Disk full" }))
        : nodeApplicationFileSystem.writeFile(...write);
    },
  };
}
const paths = (operations: readonly { readonly kind: string; readonly path: string }[]) =>
  operations.filter(({ kind }) => kind === "write-file").map((operation) => operation.path);

oracleProperty<number[], Attempt[]>({
  id: "application.failed-writes",
  owns: ["src/modules/application/lib/application.ts"],
  law: {
    statement:
      "When a write fails, finished changes stay, the report says what did and didn't finish, and .buttons.json is saved only after everything else succeeds. A fresh plan finishes the work.",
    authority: "README.md, Rerun, update, or remove: Application is not transactional",
    limits:
      "Up to 4 failed attempts to create four files, then one without failures. Each failure happens before the file is opened. File removal, partial writes and later removal of the bundles are not covered.",
  },
  histories: {
    // Each number is how many writes succeed before the disk fails.
    arbitrary: fc.array(fc.nat({ max: fileCount }), { maxLength: 4 }),
    runs: 100,
    fixedSeeds: [1],
    fixed: [
      { name: "fail immediately, midway, then on .buttons.json", history: [0, 2, 1] },
      { name: "no failures", history: [] },
    ],
  },
  model: (history) => {
    let left = fileCount;
    return [...history, Infinity].map((successes) => {
      const completed = successes >= left;
      left -= Math.min(successes, left);
      return {
        status: completed ? "completed" : "failed",
        written: fileCount - left,
        saved: completed,
        accurate: true,
      };
    });
  },
  driver: async (history, observe) => {
    // The driver runs outside a test context, so it deletes the fixture itself.
    const f = await setup({ onTestFinished: () => undefined });
    try {
      await f.add("guides", { name: "guides", requires: [] });
      for (const guide of guides) {
        await f.write(`guides/files/${guide}`, guide);
      }
      await fs.rm(path.join(f.project, "package.json"));
      for (const successes of [...history, Infinity]) {
        const before = await snapshot(f.project);
        const report = await Effect.runPromise(
          Effect.gen(function* () {
            const plan = yield* f.plan(["guides"]);
            return yield* applyPlan(plan, {
              approved: true,
              fileSystem: failingAt(successes),
            }).pipe(
              Effect.catchIf(Schema.is(ApplicationError), (error) => Effect.succeed(error.report)),
            );
          }),
        );
        const after = await snapshot(f.project);
        const existing = Object.keys(after);
        const wrote = existing.filter((file) => before[file] === undefined);
        const missing = [...guides, ".buttons.json"].filter((file) => after[file] === undefined);
        observe("attempt", {
          status: report.status,
          written: existing.length,
          saved: existing.includes(".buttons.json"),
          accurate:
            paths(report.completed).toSorted().join() === wrote.toSorted().join() &&
            paths(report.incomplete).toSorted().join() === missing.toSorted().join(),
        });
      }
    } finally {
      await fs.rm(f.root, { recursive: true, force: true });
    }
  },
  check: (_history, trace, expected) =>
    differs(
      "attempt",
      "failed writes",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "a failed attempt saves .buttons.json",
      law: "failed writes",
      history: { fixed: "fail immediately, midway, then on .buttons.json" },
      corrupt: ([, ...rest]) => [
        {
          checkpoint: "attempt",
          value: { status: "failed", written: 0, saved: true, accurate: true },
        },
        ...rest,
      ],
    },
  ],
});
