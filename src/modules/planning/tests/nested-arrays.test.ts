import assert from "node:assert/strict";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { contribute, output, writeTarget } from "./composition-fixtures.ts";

it.effect(
  "explicit nested arrays append without concatenating their enclosing tuples",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const fields = { "/rules/example/1/allow": { merge: "append-unique" } };
    yield* contribute(
      f,
      "one",
      {
        rules: { example: ["error", { allow: ["one", "shared"] }] },
      },
      { fields },
    );
    yield* contribute(
      f,
      "two",
      {
        rules: { example: ["error", { allow: ["shared", "two"] }] },
      },
      { fields },
    );
    assert.deepEqual(yield* output(f, ["two", "one"]), {
      rules: { example: ["error", { allow: ["one", "shared", "two"] }] },
    });
  }),
);

it.effect(
  "nested append ownership preserves project items through reruns, updates, and deselection",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const fields = { "/rules/example/1/allow": { merge: "append-unique" } };
    yield* contribute(
      f,
      "one",
      {
        rules: { example: ["error", { allow: ["one", "shared"] }] },
      },
      { fields },
    );
    yield* contribute(
      f,
      "two",
      {
        rules: { example: ["error", { allow: ["two", "shared"] }] },
      },
      { fields },
    );
    yield* writeTarget(f, {
      rules: { example: ["warn", { allow: ["local"], localOption: true }] },
    });
    const initial = yield* f.load(["one", "two"]);
    const created = yield* output(f, ["one", "two"]);
    assert.deepEqual(created, {
      rules: {
        example: ["error", { allow: ["local", "one", "shared", "two"], localOption: true }],
      },
    });
    yield* writeTarget(f, created);
    assert.deepEqual(yield* output(f, ["two", "one"], initial.bundles), created);
    yield* contribute(
      f,
      "one",
      {
        rules: { example: ["error", { allow: ["updated"] }] },
      },
      { fields },
    );
    const updated = yield* output(f, ["one"], initial.bundles);
    assert.deepEqual(updated, {
      rules: { example: ["error", { allow: ["local", "updated"], localOption: true }] },
    });
    yield* writeTarget(f, updated);
    assert.deepEqual(yield* output(f, [], (yield* f.load(["one"])).bundles), {
      rules: { example: ["error", { allow: ["local"], localOption: true }] },
    });
  }),
);

for (const [label, second, fields] of [
  [
    "different severities",
    ["warn", { allow: ["two"] }],
    { "/rules/example/1/allow": { merge: "append-unique" } },
  ],
  [
    "different tuple lengths",
    ["error", { allow: ["two"] }, true],
    { "/rules/example/1/allow": { merge: "append-unique" } },
  ],
  [
    "undeclared sibling arrays",
    ["error", { allow: ["two"], other: ["two"] }],
    { "/rules/example/1/allow": { merge: "append-unique" } },
  ],
  ["missing nested merge declarations", ["error", { allow: ["one"], other: ["one"] }], {}],
] as const) {
  it.effect(
    `nested array composition rejects ${label}`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* contribute(
        f,
        "one",
        {
          rules: { example: ["error", { allow: ["one"], other: ["one"] }] },
        },
        { fields: { "/rules/example/1/allow": { merge: "append-unique" } } },
      );
      yield* contribute(f, "two", { rules: { example: second } }, { fields });
      yield* assertFails(output(f, ["one", "two"]), /Incompatible/);
    }),
  );
}

it.effect(
  "nested append rejects non-array project values",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "one",
      {
        rules: { example: ["error", { allow: ["one"] }] },
      },
      { fields: { "/rules/example/1/allow": { merge: "append-unique" } } },
    );
    yield* writeTarget(f, { rules: { example: ["error", { allow: null }] } });
    yield* assertFails(output(f, ["one"]), /non-array project value/);
    yield* writeTarget(f, { rules: { example: false } });
    yield* assertFails(output(f, ["one"]), /non-array project value/);
  }),
);

it.effect(
  "indexed ownership honors inherited seeds and more-specific replacements",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const fields = { "/tuple/1/allow": { mode: "replace", merge: "append-unique" } };
    yield* contribute(
      f,
      "one",
      { tuple: ["default", { allow: ["one"] }] },
      {
        defaultMode: "seed",
        fields,
      },
    );
    yield* writeTarget(f, { tuple: [false, { allow: ["local"] }] });
    const initial = yield* f.load(["one"]);
    const created = yield* output(f, ["one"]);
    assert.deepEqual(created, { tuple: [false, { allow: ["local", "one"] }] });
    yield* writeTarget(f, created);
    yield* contribute(
      f,
      "one",
      { tuple: ["changed", { allow: ["two"] }] },
      {
        defaultMode: "seed",
        fields,
      },
    );
    assert.deepEqual(yield* output(f, ["one"], initial.bundles), {
      tuple: [false, { allow: ["local", "two"] }],
    });
  }),
);

it.effect(
  "explicit nested field replacement restores the original contribution on deselection",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const at = "/rules/example/1/allow";
    yield* contribute(
      f,
      "one",
      {
        rules: { example: ["error", { allow: ["one"] }] },
      },
      { fields: { [at]: { merge: "append-unique" } } },
    );
    yield* contribute(
      f,
      "two",
      {
        rules: { example: ["error", { allow: ["two"] }] },
      },
      { fields: { [at]: { merge: "append-unique", replaces: "one" } } },
    );
    yield* writeTarget(f, { rules: { example: ["warn", { allow: ["local"] }] } });
    const initial = yield* f.load(["one", "two"]);
    const replaced = yield* output(f, ["one", "two"]);
    assert.deepEqual(replaced, { rules: { example: ["error", { allow: ["local", "two"] }] } });
    yield* writeTarget(f, replaced);
    assert.deepEqual(yield* output(f, ["one"], initial.bundles), {
      rules: { example: ["error", { allow: ["local", "one"] }] },
    });
  }),
);
