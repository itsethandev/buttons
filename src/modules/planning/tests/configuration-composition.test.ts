import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import {
  assertFails,
  defined,
  encodeJson,
  json,
  object,
  objects,
} from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { resolveInputs, loadPolicy } from "../../policy/index.ts";
import { planProject } from "../index.ts";
import { contribute, output, writeTarget } from "./composition-fixtures.ts";
async function setup(t: Parameters<typeof fixture>[0], a: object, b: object, fields?: object) {
  const f = await fixture(t);
  for (const [id, value] of [
    ["one", a],
    ["two", b],
  ] as const) {
    await f.add(id, {
      name: id,
      requires: [],
      files: [
        {
          source: "files/config.json",
          target: "config.json",
          operation: "compose",
          format: "json",
          ...(fields === undefined || !("ignores" in value) ? {} : { fields }),
        },
      ],
    });
    await fs.mkdir(path.join(f.policy, id, "files"));
    await fs.writeFile(path.join(f.policy, id, "files/config.json"), JSON.stringify(value));
  }
  const plan = Effect.fnUntraced(function* () {
    return yield* planProject(f.project, yield* resolveInputs(yield* f.load(["two", "one"]), {}));
  });
  return { ...f, plan };
}
it.effect(
  "objects compose recursively and identical values coalesce",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() =>
      setup(t, { rules: { a: "error", shared: true } }, { rules: { b: "error", shared: true } }),
    );
    const file = (yield* f.plan()).files.find(
      (candidate) => candidate.path === "config.json",
    )?.after;
    assert.ok(file?.kind === "file");
    assert.deepEqual(json(Buffer.from(file.base64, "base64").toString()), {
      rules: { a: "error", b: "error", shared: true },
    });
  }),
);
for (const [a, b] of [
  [{ value: 1 }, { value: 2 }],
  [{ values: [1] }, { values: [2] }],
  [{ value: {} }, { value: [] }],
]) {
  it.effect(
    "incompatible scalar, array, or structural values fail",
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => setup(t, defined(a), defined(b)));
      yield* assertFails(f.plan(), /Incompatible/);
    }),
  );
}
it.effect(
  "only explicitly declared arrays append with exact duplicate removal",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() =>
      setup(
        t,
        { ignores: ["dist", "coverage"] },
        { ignores: ["coverage", "generated"] },
        { "/ignores": { merge: "append-unique" } },
      ),
    );
    const file = (yield* f.plan()).files.find(
      (candidate) => candidate.path === "config.json",
    )?.after;
    assert.ok(file?.kind === "file");
    assert.deepEqual(json(Buffer.from(file.base64, "base64").toString()), {
      ignores: ["dist", "coverage", "generated"],
    });
  }),
);
it.effect(
  "incompatible composition declarations fail",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() =>
      setup(
        t,
        { ignores: ["one"] },
        { ignores: ["two"] },
        { "/ignores": { merge: "append-unique" } },
      ),
    );
    const file = path.join(f.policy, "two/bundle.json");
    const declaration = json(yield* Effect.promise(() => fs.readFile(file, "utf8")));
    const entry = { ...defined(objects(declaration.files)[0]) };
    delete entry.fields;
    const files = [entry];
    yield* Effect.promise(() => fs.writeFile(file, encodeJson({ ...declaration, files })));
    yield* assertFails(f.plan(), /composition declarations/);
  }),
);
it.effect(
  "unrelated object fragments need not repeat another bundle's array declarations",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() =>
      setup(
        t,
        { ignores: ["dist"] },
        { rules: { check: true } },
        { "/ignores": { merge: "append-unique" } },
      ),
    );
    yield* Effect.promise(() =>
      f.add("two", {
        name: "Two",
        requires: [],
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "jsonc",
          },
        ],
      }),
    );
    yield* f.plan();
  }),
);
it.effect(
  "explicit source-local field replacement restores the original on deselection",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() =>
      setup(
        t,
        { rules: { "example/rule": "error", keep: true } },
        { rules: { "example/rule": "off" } },
      ),
    );
    const files = [
      {
        source: "files/config.json",
        target: "config.json",
        operation: "compose",
        format: "json",
        fields: { "/rules/example~1rule": { replaces: "one" } },
      },
    ];
    yield* Effect.promise(() => f.add("two", { name: "Two", requires: ["one"], files }));
    const current = yield* f.load(["two"]);
    const resolved = yield* resolveInputs(current, {});
    const initial = yield* planProject(f.project, resolved);
    const after = initial.files.find((entry) => entry.path === "config.json")?.after;
    assert.ok(after?.kind === "file");
    assert.deepEqual(json(Buffer.from(after.base64, "base64").toString()), {
      rules: { "example/rule": "off", keep: true },
    });
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "config.json"), Buffer.from(after.base64, "base64")),
    );
    const restored = yield* planProject(
      f.project,
      yield* resolveInputs(yield* f.load(["one"]), {}),
      {
        previousBundles: current.bundles,
      },
    );
    const original = restored.files.find((entry) => entry.path === "config.json")?.after;
    assert.ok(original?.kind === "file");
    assert.equal(
      object(json(Buffer.from(original.base64, "base64").toString()).rules)["example/rule"],
      "error",
    );
    const external = yield* loadPolicy(f.policy, ["one"], {
      repository: "other/policy",
      commit: "a".repeat(40),
    });
    yield* assertFails(
      planProject(
        f.project,
        yield* resolveInputs(
          {
            ...current,
            sources: [...current.sources, ...external.sources],
            bundles: [...current.bundles, ...external.bundles],
          },
          {},
        ),
      ),
      /Incompatible contributions/,
    );
    yield* Effect.promise(() =>
      f.add("two", {
        name: "Two",
        requires: ["one"],
        files: [
          { ...defined(files[0]), fields: { "/rules/example~1rule": { replaces: "missing" } } },
        ],
      }),
    );
    yield* assertFails(f.plan(), /selected ordinary contribution/);
  }),
);

it.effect("JSONC edits preserve comments, local formatting, and trailing commas", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "policy",
      { settings: { strict: true, added: true }, items: ["new"] },
      { format: "jsonc", fields: { "/items": { merge: "append-unique" } } },
    );
    const content =
      '// Header\r\n{\r\n\t"settings": {\r\n\t\t"strict" : false, // local, comment\r\n\t\t"keep":  1,\r\n\t},\r\n\t"items": [/*project*/ "old"],\r\n}\r\n';
    yield* Effect.promise(() => fs.writeFile(path.join(f.project, "config.json"), content));
    const plan = yield* planProject(f.project, yield* resolveInputs(yield* f.load(["policy"]), {}));
    const after = plan.files.find((entry) => entry.path === "config.json")?.after;
    assert.ok(after?.kind === "file");
    assert.equal(
      Buffer.from(after.base64, "base64").toString(),
      content
        .replace("false", "true")
        .replace("1,", '1,\r\n\t\t"added": true,')
        .replace('"old"]', '"old", "new" ]'),
    );
  }),
);

it.effect("an existing-only contribution never claims a field in a file created after setup", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "optional", { enabled: true }, { ifExists: true });
    const selected = yield* resolveInputs(yield* f.load(["optional"]), {});
    const plan = yield* planProject(f.project, selected);
    assert.equal(plan.files.find((file) => file.path === "config.json")?.after.kind, "absent");
    yield* writeTarget(f, { enabled: false });
    assert.deepEqual(yield* output(f, [], selected.policy.bundles), { enabled: false });
    assert.deepEqual(yield* output(f, ["optional"]), { enabled: true });
    assert.deepEqual(yield* output(f, [], selected.policy.bundles), {});
  }),
);
