import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails, encodeJson } from "../../../../tests/shared/assertions.ts";
import { fixture, revision, snapshot } from "../../../../tests/shared/fixtures.ts";
import { applySavedPlan, inspectSource, savePlan } from "../index.ts";
it.effect(
  "source inspection reports the exact revision and bundle metadata without reading the target",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("extra", { name: "Extra", hidden: true }));
    yield* Effect.promise(() => fs.unlink(path.join(f.project, "package.json")));
    const before = yield* Effect.promise(() => snapshot(f.project));
    const result = yield* inspectSource("Example/Fork", f.store);
    assert.equal(result.repository, "example/fork");
    assert.equal(result.commit, revision.commit);
    assert.equal(result.bundles[1]?.hidden, true);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
it.effect(
  "headless plans are read-only, reject stale targets/runtime, and ignore policy and test edits in executable identity",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("base", { name: "Tools", note: "**Review** docs/guide.md." }),
    );
    yield* Effect.promise(() => fs.mkdir(path.join(f.root, "bin")));
    yield* Effect.promise(() => fs.mkdir(path.join(f.root, "schemas")));
    yield* Effect.promise(() =>
      fs.mkdir(path.join(f.root, "src/modules/example/tests"), { recursive: true }),
    );
    yield* Effect.promise(() => fs.writeFile(path.join(f.root, "package.json"), "{}"));
    const runtime = path.join(f.root, "src/modules/example/index.ts");
    yield* Effect.promise(() => fs.writeFile(runtime, "// runtime"));
    const testFile = path.join(f.root, "src/modules/example/tests/test.ts");
    yield* Effect.promise(() => fs.writeFile(testFile, "// test"));
    const config = path.join(f.root, "setup.json");
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        encodeJson({ schemaVersion: 2, sources: [f.config()], packageManager: "npm" }),
      ),
    );
    const before = yield* Effect.promise(() => snapshot(f.project));
    const create = (name: string) =>
      savePlan({
        projectRoot: f.project,
        packageRoot: f.root,
        configFile: config,
        out: path.join(f.root, name),
        sources: f.store,
      }).pipe(Effect.map(({ saved }) => saved));
    const first = yield* create("first.plan");
    assert.deepEqual(first.plan.notes, [
      { bundle: "example/fork:base", name: "Tools", message: "**Review** docs/guide.md." },
    ]);
    yield* Effect.promise(() => fs.writeFile(testFile, "// test edit"));
    yield* Effect.promise(() => fs.writeFile(path.join(f.policy, "README.md"), "policy docs"));
    assert.equal((yield* create("second.plan")).generator, first.generator);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    yield* assertFails(create("first.plan"), /EEXIST/);
    yield* Effect.promise(() => fs.writeFile(runtime, "// new runtime"));
    yield* assertFails(
      applySavedPlan(path.join(f.root, "first.plan"), f.root),
      /Generator changed/,
    );
    yield* Effect.promise(() => fs.writeFile(runtime, "// runtime"));
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "package.json"), '{"changed":true}'),
    );
    yield* assertFails(applySavedPlan(path.join(f.root, "first.plan"), f.root), /changed/i);
  }),
);
it.effect(
  "headless planning rejects missing answers, mutable commits, duplicate sources, and hidden explicit selections",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("base", {
        inputs: [
          {
            id: "label",
            prompt: "Label",
            type: "string",
            default: "default",
            destination: { file: ".oxlintrc.json", field: ["label"] },
          },
        ],
      }),
    );
    yield* Effect.promise(() => f.write("base/files/.oxlintrc.json", { label: "placeholder" }));
    const config = path.join(f.root, "setup.json");
    const out = path.join(f.root, "plan.json");
    const before = yield* Effect.promise(() => snapshot(f.project));
    for (const [sources, expression] of [
      [[f.config()], /Missing explicit/],
      [[{ ...f.config(), commit: "main" }], /exact policy commit/],
      [[f.config(), f.config()], /Duplicate/],
    ] as const) {
      yield* Effect.promise(() =>
        fs.writeFile(config, encodeJson({ schemaVersion: 2, sources, packageManager: "npm" })),
      );
      yield* assertFails(
        savePlan({
          projectRoot: f.project,
          packageRoot: f.root,
          configFile: config,
          out,
          sources: f.store,
        }),
        expression,
      );
    }
    yield* Effect.promise(() => assert.rejects(fs.stat(out), { code: "ENOENT" }));
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
