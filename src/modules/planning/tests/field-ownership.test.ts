import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { resolveInputs } from "../../policy/index.ts";
import { planProject } from "../index.ts";
import { contribute, output, writeTarget } from "./composition-fixtures.ts";

it.effect(
  "seed fills absent fields but preserves existing falsy, object, and array values",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "defaults",
      {
        rules: {
          disabled: "error",
          nullable: true,
          zero: 1,
          empty: "default",
          tuple: ["error"],
          missing: "warn",
        },
        settings: { added: true },
      },
      { defaultMode: "seed" },
    );
    yield* writeTarget(f, {
      rules: { disabled: false, nullable: null, zero: 0, empty: "", tuple: ["off"], local: true },
      settings: { local: true },
    });
    assert.deepEqual(yield* output(f, ["defaults"]), {
      rules: {
        disabled: false,
        nullable: null,
        zero: 0,
        empty: "",
        tuple: ["off"],
        local: true,
        missing: "warn",
      },
      settings: { local: true, added: true },
    });
  }),
);

it.effect(
  "subtree modes inherit and more-specific modes win without claiming unrelated rules",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "mixed",
      {
        rules: {
          enforced: "error",
          optional: "warn",
          nested: { enforced: true, optional: true },
        },
        other: true,
      },
      {
        defaultMode: "seed",
        fields: {
          "/rules": { mode: "replace" },
          "/rules/optional": { mode: "seed" },
          "/rules/nested/optional": { mode: "seed" },
        },
      },
    );
    yield* writeTarget(f, {
      rules: {
        enforced: "off",
        optional: "off",
        local: true,
        nested: { enforced: false, optional: false },
      },
      other: false,
    });
    assert.deepEqual(yield* output(f, ["mixed"]), {
      rules: {
        enforced: "error",
        optional: "off",
        local: true,
        nested: { enforced: true, optional: false },
      },
      other: false,
    });
  }),
);

it.effect(
  "seeded values survive updates and deselection while enforced fields are removed",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "mixed",
      { rules: { optional: "warn", enforced: "error" }, list: ["initial"] },
      {
        defaultMode: "seed",
        fields: { "/rules/enforced": { mode: "replace" } },
      },
    );
    const initial = yield* f.load(["mixed"]);
    const created = yield* output(f, ["mixed"]);
    yield* writeTarget(f, created);
    yield* contribute(
      f,
      "mixed",
      { rules: { optional: "error", enforced: "warn" }, list: ["updated"] },
      {
        defaultMode: "seed",
        fields: { "/rules/enforced": { mode: "replace" } },
      },
    );
    const updated = yield* output(f, ["mixed"], initial.bundles);
    assert.deepEqual(updated, { rules: { optional: "warn", enforced: "warn" }, list: ["initial"] });
    yield* writeTarget(f, updated);
    assert.deepEqual(yield* output(f, [], (yield* f.load(["mixed"])).bundles), {
      rules: { optional: "warn" },
      list: ["initial"],
    });
  }),
);

it.effect(
  "changing replace to seed hands off the current project value",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "policy", { rules: { choice: "error" }, list: ["policy"] });
    const prior = yield* f.load(["policy"]);
    yield* writeTarget(f, { rules: { choice: "project" }, list: ["local", "policy"] });
    yield* contribute(
      f,
      "policy",
      { rules: { choice: "warn" }, list: ["default"] },
      { defaultMode: "seed" },
    );
    assert.deepEqual(yield* output(f, ["policy"], prior.bundles), {
      rules: { choice: "project" },
      list: ["local", "policy"],
    });
  }),
);

for (const mode of ["seed", "replace"]) {
  it.effect(
    `${mode} reports incompatible project parents instead of overwriting them`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* contribute(f, "policy", { rules: { choice: "error" } }, { defaultMode: mode });
      yield* writeTarget(f, { rules: false });
      yield* assertFails(output(f, ["policy"]), /non-object project value/);
    }),
  );
}

it.effect(
  "different ownership modes conflict even when bundles supply identical values",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { rules: { choice: "error" } }, { defaultMode: "seed" });
    yield* contribute(f, "strict", { rules: { choice: "error" } });
    yield* assertFails(output(f, ["defaults", "strict"]), /Incompatible composition declarations/);
  }),
);

it.effect(
  "explicit bundle replacement supersedes both value and ownership, then restores the seed",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { rules: { choice: "warn" } }, { defaultMode: "seed" });
    yield* contribute(
      f,
      "strict",
      { rules: { choice: "error" } },
      {
        fields: { "/rules/choice": { replaces: "defaults" } },
      },
    );
    const selected = yield* f.load(["defaults", "strict"]);
    yield* writeTarget(f, { rules: { choice: "off" } });
    assert.deepEqual(yield* output(f, ["defaults", "strict"]), { rules: { choice: "error" } });
    yield* writeTarget(f, { rules: { choice: "error" } });
    assert.deepEqual(yield* output(f, ["defaults"], selected.bundles), {
      rules: { choice: "error" },
    });
    yield* writeTarget(f, {});
    assert.deepEqual(yield* output(f, ["defaults"]), { rules: { choice: "warn" } });
  }),
);

it.effect(
  "object replacement supersedes inherited ownership and nested field settings",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { rules: { a: "warn", b: "warn" } }, { defaultMode: "seed" });
    yield* contribute(
      f,
      "strict",
      { rules: { a: "error", b: "error" } },
      {
        fields: { "/rules": { replaces: "defaults" }, "/rules/b": { mode: "seed" } },
      },
    );
    yield* writeTarget(f, { rules: { a: "off", b: "off", local: true } });
    assert.deepEqual(yield* output(f, ["defaults", "strict"]), {
      rules: { a: "error", b: "off", local: true },
    });
  }),
);

it.effect(
  "append arrays manage only contributed items across updates and removal",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const options = {
      defaultMode: "seed",
      fields: { "/ignores": { mode: "replace", merge: "append-unique" } },
    };
    yield* contribute(f, "policy", { ignores: ["dist", "coverage"] }, options);
    yield* writeTarget(f, { ignores: ["local", "dist"] });
    const prior = yield* f.load(["policy"]);
    assert.deepEqual(yield* output(f, ["policy"]), { ignores: ["local", "dist", "coverage"] });
    yield* writeTarget(f, { ignores: ["local", "dist", "coverage", "custom"] });
    yield* contribute(f, "policy", { ignores: ["build", "coverage"] }, options);
    const updated = yield* output(f, ["policy"], prior.bundles);
    assert.deepEqual(updated, { ignores: ["local", "dist", "custom", "build", "coverage"] });
    yield* writeTarget(f, updated);
    assert.deepEqual(yield* output(f, [], (yield* f.load(["policy"])).bundles), {
      ignores: ["local", "dist", "custom"],
    });
  }),
);

it.effect(
  "atomic arrays replace the whole value when no merge is declared",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "policy", { rule: ["error", { option: true }] });
    yield* writeTarget(f, { rule: ["off"] });
    assert.deepEqual(yield* output(f, ["policy"]), { rule: ["error", { option: true }] });
  }),
);

it.effect(
  "seeds refill deleted fields but preserve existing empty parents on removal",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { rules: { choice: "warn" } }, { defaultMode: "seed" });
    const prior = yield* f.load(["defaults"]);
    yield* writeTarget(f, { rules: {} });
    assert.deepEqual(yield* output(f, [], prior.bundles), { rules: {} });
    assert.deepEqual(yield* output(f, ["defaults"], prior.bundles), { rules: { choice: "warn" } });
  }),
);

it.effect(
  "enforcement can take ownership of a previously seeded value",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "policy", { choice: "warn" }, { defaultMode: "seed" });
    const prior = yield* f.load(["policy"]);
    yield* writeTarget(f, { choice: "off", local: true });
    yield* contribute(f, "policy", { choice: "error" });
    assert.deepEqual(yield* output(f, ["policy"], prior.bundles), { choice: "error", local: true });
    yield* writeTarget(f, { choice: "edited", local: true });
    assert.deepEqual(yield* output(f, [], (yield* f.load(["policy"])).bundles), { local: true });
  }),
);

it.effect(
  "independent object fragments retain their own inherited modes in either selection order",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "one", { rules: { optional: "warn" } }, { defaultMode: "seed" });
    yield* contribute(f, "two", { rules: { enforced: "error" } });
    yield* writeTarget(f, { rules: { optional: "off", enforced: "off", local: true } });
    const expected = { rules: { optional: "off", enforced: "error", local: true } };
    assert.deepEqual(yield* output(f, ["one", "two"]), expected);
    assert.deepEqual(yield* output(f, ["two", "one"]), expected);
  }),
);

it.effect(
  "explicit replacement can change an atomic seeded array into managed appended items",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { values: ["default"] }, { defaultMode: "seed" });
    yield* contribute(
      f,
      "strict",
      { values: ["enforced"] },
      {
        fields: { "/values": { mode: "replace", merge: "append-unique", replaces: "defaults" } },
      },
    );
    yield* writeTarget(f, { values: ["local"] });
    assert.deepEqual(yield* output(f, ["defaults", "strict"]), { values: ["local", "enforced"] });
  }),
);

it.effect(
  "append arrays reject existing non-array values",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "policy",
      { values: ["policy"] },
      { fields: { "/values": { merge: "append-unique" } } },
    );
    yield* writeTarget(f, { values: false });
    yield* assertFails(output(f, ["policy"]), /non-array project value/);
  }),
);

it.effect(
  "identical replacements coalesce but differing replacement ownership fails",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "base-rule", { choice: "warn" }, { defaultMode: "seed" });
    const fields = { "/choice": { replaces: "base-rule" } };
    yield* contribute(f, "one", { choice: "error" }, { fields });
    yield* contribute(f, "two", { choice: "error" }, { fields });
    assert.deepEqual(yield* output(f, ["base-rule", "one", "two"]), { choice: "error" });
    yield* contribute(f, "two", { choice: "error" }, { defaultMode: "seed", fields });
    yield* assertFails(output(f, ["base-rule", "one", "two"]), /Conflicting replacements/);
  }),
);

it.effect(
  "replacement chains and overlapping replacements fail regardless of bundle order",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "base-rule", { rules: { choice: "warn" } });
    yield* contribute(
      f,
      "one",
      { rules: { choice: "error" } },
      { fields: { "/rules/choice": { replaces: "base-rule" } } },
    );
    yield* contribute(
      f,
      "two",
      { rules: { choice: "off" } },
      { fields: { "/rules/choice": { replaces: "one" } } },
    );
    yield* assertFails(output(f, ["base-rule", "one", "two"]), /Replacement chains/);
    yield* contribute(
      f,
      "two",
      { rules: { choice: "off" } },
      { fields: { "/rules": { replaces: "base-rule" } } },
    );
    yield* assertFails(output(f, ["base-rule", "one", "two"]), /Overlapping replacements/);
  }),
);

it.effect(
  "seeding existing values leaves target comments and formatting untouched",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "defaults", { choice: "warn" }, { defaultMode: "seed", format: "jsonc" });
    const content = '{\n  // Project choice\n  "choice": "off",\n}\n';
    yield* Effect.promise(() => fs.writeFile(path.join(f.project, "config.json"), content));
    const resolved = yield* resolveInputs(yield* f.load(["defaults"]), {});
    const plan = yield* planProject(f.project, resolved);
    const file = plan.files.find((entry) => entry.path === "config.json");
    assert.equal(file?.kind, "noop");
    assert.deepEqual(file?.after, file?.before);
  }),
);

it.effect(
  "append arrays remove duplicate source items even when their parent is absent",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "policy",
      { nested: { values: ["a", "a", "b"] } },
      {
        fields: { "/nested/values": { merge: "append-unique" } },
      },
    );
    assert.deepEqual(yield* output(f, ["policy"]), { nested: { values: ["a", "b"] } });
  }),
);
