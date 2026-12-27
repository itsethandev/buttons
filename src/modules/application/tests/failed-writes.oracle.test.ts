/*
 * This oracle owns what a failed application leaves behind, checked on the report and the project
 * after every attempt.
 *
 * ```ts
 * apply(plan); // second write fails → 1 file written, the new selection isn't saved
 * apply(freshPlan); // → writes the rest, then saves the selection
 * remove(bundle); // → the project is back to how it started
 * ```
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Effect, Schema } from "effect";
import * as fc from "fast-check";

import { json } from "../../../../tests/shared/assertions.ts";
import { snapshot } from "../../../../tests/shared/fixtures.ts";
import { loadPreviousIntent, selectionFilename } from "../../policy/index.ts";
import { nodeApplicationFileSystem } from "../adapters.ts";
import { ApplicationError, applyPlan, OperationError } from "../index.ts";
import { setup } from "./application-fixtures.ts";

interface Attempt {
  readonly status: string;
  /** Project files in place, not counting .buttons.json. */
  readonly written: number;
  readonly saved: boolean;
  /** The report names exactly the files this attempt wrote and the ones it still owes. */
  readonly accurate: boolean;
}
interface Outcome {
  readonly attempts: readonly Attempt[];
  /** What is left after the bundle is removed again. */
  readonly removed: Readonly<Record<string, unknown>>;
}
const guides = ["docs/a.md", "docs/deep/b.md", "z.md"];
const contribution = {
  rules: { managed: "on" },
  ignore: ["dist"],
  check: "lint",
  paths: { root: "src", include: ["lib"] },
};
const project = { rules: { local: "on" }, ignore: ["local"], check: "build" };
const fileCount = guides.length + 1;

/** Every write fails once this many project files are written. */
function failingAfter(limit: number) {
  let written = 0;
  return {
    ...nodeApplicationFileSystem,
    writeFile: (...write: Parameters<typeof nodeApplicationFileSystem.writeFile>) => {
      if (written >= limit) {
        return Effect.fail(new OperationError({ detail: "Disk full" }));
      }
      if (path.basename(write[0]) !== selectionFilename) {
        written += 1;
      }
      return nodeApplicationFileSystem.writeFile(...write);
    },
  };
}
const paths = (operations: readonly { readonly kind: string; readonly path: string }[]) =>
  operations.filter(({ kind }) => kind === "write-file").map((operation) => operation.path);

oracleProperty<number[], Outcome>({
  id: "application.failed-writes",
  owns: ["src/modules/application/lib/application.ts"],
  law: {
    statement:
      "When a write fails, finished changes stay, the report says what did and didn't finish, and .buttons.json keeps the previous selection until everything else succeeds. A fresh plan finishes the work, and removing the bundle later still removes everything it added.",
    authority: "README.md, Rerun, update, or remove: Application is not transactional",
    limits:
      "Up to 4 failed attempts to add one bundle, then one without failures, then its removal. Each failure happens before the file is opened. Partial writes, failed removals and retries with a different selection are not covered.",
  },
  histories: {
    // Each number is how many project files are written before the disk fails.
    arbitrary: fc.array(fc.nat({ max: fileCount + 1 }), { maxLength: 4 }),
    runs: 100,
    fixedSeeds: [1],
    fixed: [
      { name: "fail immediately, midway, then on .buttons.json", history: [0, 2, 2] },
      { name: "fail only on .buttons.json", history: [fileCount] },
      { name: "no failures", history: [] },
    ],
  },
  model: (history) => {
    let left = fileCount;
    let saved = false;
    const attempts = [...history, Infinity].map((limit) => {
      saved ||= limit > left;
      left -= Math.min(limit, left);
      return {
        status: saved ? "completed" : "failed",
        written: fileCount - left,
        saved,
        accurate: true,
      };
    });
    return { attempts, removed: { "config.json": project } };
  },
  driver: async (history, observe) => {
    // The driver runs outside a test context, so it deletes the fixture itself.
    const f = await setup({ onTestFinished: () => undefined });
    const read = async () => {
      const { [selectionFilename]: _state, ...files } = await snapshot(f.project);
      const intent = await Effect.runPromise(loadPreviousIntent(f.project));
      return { files, saved: (intent?.sources.length ?? 0) > 0 };
    };
    const attempt = async (bundles: readonly string[], limit: number) =>
      await Effect.runPromise(
        Effect.gen(function* () {
          const saved = (yield* loadPreviousIntent(f.project))?.sources[0];
          const previousBundles = saved === undefined ? [] : (yield* f.load(saved.bundles)).bundles;
          const plan = yield* f.plan(bundles, { previousBundles });
          return yield* applyPlan(plan, {
            approved: true,
            fileSystem: failingAfter(limit),
          }).pipe(
            Effect.catchIf(Schema.is(ApplicationError), (error) => Effect.succeed(error.report)),
          );
        }),
      );
    try {
      await f.add("tools", { name: "tools", requires: [] });
      for (const guide of guides) {
        await f.write(`tools/files/${guide}`, guide);
      }
      await f.write("tools/files/config.json", contribution);
      await f.add("tools", {
        requires: [],
        files: [
          ...guides.map((guide) => ({
            source: `files/${guide}`,
            target: guide,
            operation: "replace",
          })),
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: {
              "/ignore": { merge: "append-unique" },
              "/check": { merge: "command-chain" },
              "/paths/include": { merge: "append-unique" },
            },
          },
        ],
      });
      await fs.rm(path.join(f.project, "package.json"));
      await f.put("config.json", project);
      const original = (await read()).files;
      for (const limit of [...history, Infinity]) {
        const before = await read();
        const report = await attempt(["tools"], limit);
        const after = await read();
        const wrote = Object.keys(after.files).filter(
          (file) => after.files[file] !== before.files[file],
        );
        const written = Object.keys(after.files).filter(
          (file) => after.files[file] !== original[file],
        );
        const missing = [...guides, "config.json"].filter((file) => !written.includes(file));
        if (after.saved && !before.saved) {
          wrote.push(selectionFilename);
        }
        if (!after.saved) {
          missing.push(selectionFilename);
        }
        observe("attempt", {
          status: report.status,
          written: written.length,
          saved: after.saved,
          accurate:
            paths(report.completed).toSorted().join() === wrote.toSorted().join() &&
            paths(report.incomplete).toSorted().join() === missing.toSorted().join(),
        });
      }
      await attempt([], Infinity);
      const { "config.json": config = "{}", ...rest } = (await read()).files;
      observe("removed", { ...rest, "config.json": json(config) });
    } finally {
      await fs.rm(f.root, { recursive: true, force: true });
    }
  },
  check: (_history, trace, expected) =>
    differs(
      "attempt",
      "failed writes",
      trace.filter(({ checkpoint }) => checkpoint === "attempt").map(({ value }) => value),
      expected.attempts,
    ) ??
    differs(
      "removed",
      "failed writes",
      trace.find(({ checkpoint }) => checkpoint === "removed")?.value,
      expected.removed,
    ) ??
    pass,
  calibrations: [
    {
      name: "a failed attempt saves the new selection",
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
    {
      name: "removal leaves what a failed attempt added",
      law: "failed writes",
      history: { fixed: "fail only on .buttons.json" },
      corrupt: (trace) => [
        ...trace.slice(0, -1),
        {
          checkpoint: "removed",
          value: { "config.json": { ...project, ignore: ["local", "dist"] } },
        },
      ],
    },
  ],
});
