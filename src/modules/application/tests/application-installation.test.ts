import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { json, object } from "../../../../tests/shared/assertions.ts";
import { planProject } from "../../planning/index.ts";
import { resolveInputs, loadPreviousIntent, selectionFilename } from "../../policy/index.ts";
import { applyPlan, OperationError, type ApplicationDependencies } from "../index.ts";
import { setup, failure, mtimes } from "./application-fixtures.ts";
it.effect(
  "installation failure retains configuration but does not advance intent; retry completes intent",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("base", { name: "Tools", note: "Review the generated configuration." }),
    );
    let attempts = 0;
    const dependencies: ApplicationDependencies = {
      install: Effect.fnUntraced(function* (plan) {
        if (attempts < 2) {
          assert.equal(yield* loadPreviousIntent(f.project).pipe(Effect.orDie), undefined);
        }
        for (const file of plan.files) {
          if (file.after.kind === "file" && file.path !== selectionFilename) {
            const bytes = yield* Effect.promise(() => fs.readFile(path.join(f.project, file.path)));
            assert.equal(bytes.toString("base64"), file.after.base64);
          }
        }
        attempts++;
        return yield* attempts === 1
          ? new OperationError({ detail: "install failed, lockfile may be partial" })
          : Effect.void;
      }),
    };
    const error = yield* failure(applyPlan(yield* f.plan(), { approved: true, dependencies }));
    assert.equal(error.phase, "dependencies");
    assert.equal(error.report.dependencyWork, "started");
    assert.deepEqual(error.report.notes, []);
    assert.deepEqual(error.report.incomplete, [
      { kind: "install-dependencies", path: "package.json" },
      { kind: "write-file", path: selectionFilename },
    ]);
    const retry = yield* f.plan();
    assert.ok(
      retry.files
        .filter((file) => file.path !== selectionFilename)
        .every((file) => file.kind === "noop"),
    );
    const times = yield* Effect.promise(() => mtimes(f.project));
    const report = yield* applyPlan(retry, { approved: true, dependencies });
    assert.equal(report.dependencyWork, "completed");
    assert.deepEqual(report.notes, [
      {
        bundle: "example/fork:base",
        name: "Tools",
        message: "Review the generated configuration.",
      },
    ]);
    assert.equal(attempts, 2);
    const after = yield* Effect.promise(() => mtimes(f.project));
    delete after[selectionFilename];
    assert.deepEqual(after, times);
    yield* applyPlan(yield* f.plan(), { approved: true, dependencies });
    assert.equal(attempts, 3);
  }),
);
it.effect(
  "configuration finishes but answers are not saved when installation fails",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("base", {
        name: "Base",
        inputs: [
          {
            id: "stylesheet",
            prompt: "Stylesheet",
            type: "path",
            destination: { file: ".oxfmtrc.json", field: ["sortTailwindcss", "stylesheet"] },
          },
        ],
      }),
    );
    yield* Effect.promise(() =>
      f.write("base/files/.oxfmtrc.json", {
        sortTailwindcss: { stylesheet: "authored.css" },
      }),
    );
    const policy = yield* f.load();
    const resolved = yield* resolveInputs(policy, {
      "example/fork:base": { stylesheet: "src/app.css" },
    });
    const plan = yield* planProject(f.project, resolved, { manager: "npm" });
    const error = yield* failure(
      applyPlan(plan, {
        approved: true,
        dependencies: {
          install: Effect.fnUntraced(function* () {
            assert.equal(yield* loadPreviousIntent(f.project).pipe(Effect.orDie), undefined);
            const config = yield* Effect.promise(() =>
              fs.readFile(path.join(f.project, ".oxfmtrc.json"), "utf8"),
            );
            assert.equal(object(json(config).sortTailwindcss).stylesheet, "src/app.css");
            return yield* new OperationError({ detail: "Installation failed" });
          }),
        },
      }),
    );
    assert.equal(error.phase, "dependencies");
    assert.equal(error.report.dependencyWork, "started");
    assert.deepEqual(error.report.failed, { kind: "install-dependencies", path: "package.json" });
    assert.deepEqual(
      error.report.incomplete.map((entry) => entry.kind),
      ["install-dependencies", "write-file"],
    );
  }),
);
