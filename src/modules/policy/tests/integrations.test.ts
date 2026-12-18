import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { resolveInputs } from "../index.ts";

const integration = {
  name: "Combined",
  hidden: true,
  requires: [],
  activateWhen: { all: [{ selected: "base" }, { selected: "extra" }] },
};

it.effect("integrations use resolved parents without becoming explicit selections", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("extra");
      await f.add("other");
      await f.add("combined", integration);
      await f.write("combined/files/rules.json", { path: "^@@combined:directory|regex@@/" });
      await f.add("combined", {
        ...integration,
        files: [
          {
            source: "files/rules.json",
            target: "rules.json",
            operation: "compose",
            format: "json",
            when: { notSelected: "other" },
          },
        ],
        inputs: [
          {
            id: "directory",
            prompt: "Where?",
            type: "path",
            when: { all: [{ selected: "base" }, { notSelected: "other" }] },
          },
        ],
        notes: [
          {
            message: "Combined",
            when: { any: [{ selected: "other" }, { input: "directory", equals: "a.b" }] },
          },
        ],
      });
      await f.write("base/files/flags", "@@extra|selected@@");
    });
    const alone = yield* resolveInputs(yield* f.load(), {});
    assert.deepEqual(
      alone.policy.bundles.map((b) => b.id),
      ["base"],
    );
    assert.equal(
      alone.policy.bundles[0]?.files.find((file) => file.path === "flags")?.content,
      "false",
    );
    const loaded = yield* f.load(["extra"]);
    yield* assertFails(resolveInputs(loaded, {}), /Missing explicit/);
    const result = yield* resolveInputs(loaded, { "example/fork:combined": { directory: "a.b" } });
    assert.deepEqual(result.intent.sources[0]?.bundles, ["extra"]);
    assert.deepEqual(result.intent.sources[0]?.answers, { combined: { directory: "a.b" } });
    const combined = result.policy.bundles.find((b) => b.id === "combined");
    assert.equal(combined?.declaration.notes?.[0]?.message, "Combined");
    const rules = combined?.files[0];
    assert.ok(rules?.format === "json");
    assert.deepEqual(rules.value, { path: "^a\\.b/" });
    const alternate = yield* resolveInputs(yield* f.load(["other", "extra"]), {});
    const active = alternate.policy.bundles.find((b) => b.id === "combined");
    assert.deepEqual(active?.files, []);
    assert.equal(active?.declaration.notes?.[0]?.message, "Combined");
    yield* assertFails(f.load(["combined"]), /dependency-only/);
  }),
);

it.effect("integration activation cannot cascade or be forced by a requirement", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("extra");
      await f.add("combined", integration);
      await f.add("another", { ...integration, activateWhen: { all: [{ selected: "combined" }] } });
    });
    yield* assertFails(f.load(["extra"]), /ordinary bundles/);
    yield* Effect.promise(() => f.add("another", { requires: ["combined"] }));
    yield* assertFails(f.load(["another"]), /Cannot require/);
  }),
);
