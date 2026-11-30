import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails, encodeJson, object, objects } from "../../../../tests/shared/assertions.ts";
import { fixture, revision, snapshot } from "../../../../tests/shared/fixtures.ts";
import { headless } from "../index.ts";
it.effect(
  "options reports an exact source revision, visibility, dependencies and inputs without reading the target",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("extra", { name: "Extra", hidden: true }));
    yield* Effect.promise(() => fs.unlink(path.join(f.project, "package.json")));
    const before = yield* Effect.promise(() => snapshot(f.project));
    const result = object(
      (yield* headless(["options", "Example/Fork", "--json"], f.project, f.root, f.store)).result,
    );
    assert.equal(result.repository, "example/fork");
    assert.equal(result.commit, revision.commit);
    assert.equal(objects(result.bundles)[1]?.hidden, true);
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
    const create = Effect.fnUntraced(function* (name: string) {
      return object(
        (yield* headless(
          ["plan", "--config", config, "--out", path.join(f.root, name)],
          f.project,
          f.root,
          f.store,
        )).result,
      );
    });
    const first = yield* create("first.plan");
    assert.deepEqual(object(first.plan).notes, [
      { bundle: "example/fork:base", name: "Tools", message: "**Review** docs/guide.md." },
    ]);
    yield* Effect.promise(() => fs.writeFile(testFile, "// test edit"));
    yield* Effect.promise(() => fs.writeFile(path.join(f.policy, "README.md"), "policy docs"));
    assert.equal((yield* create("second.plan")).generator, first.generator);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    yield* assertFails(create("first.plan"), /EEXIST/);
    yield* Effect.promise(() => fs.writeFile(runtime, "// new runtime"));
    yield* assertFails(
      headless(["apply", path.join(f.root, "first.plan")], f.project, f.root, f.store),
      /Generator changed/,
    );
    yield* Effect.promise(() => fs.writeFile(runtime, "// runtime"));
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "package.json"), '{"changed":true}'),
    );
    yield* assertFails(
      headless(["apply", path.join(f.root, "first.plan")], f.project, f.root, f.store),
      /changed/i,
    );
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
        headless(["plan", "--config", config, "--out", out], f.project, f.root, f.store),
        expression,
      );
    }
    yield* assertFails(headless(["invalid"], f.project, f.root, f.store), /Usage/);
    yield* Effect.promise(() => assert.rejects(fs.stat(out), { code: "ENOENT" }));
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
