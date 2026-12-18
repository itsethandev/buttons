import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { applyPlan } from "../../application/index.ts";
import { resolveInputs } from "../../policy/index.ts";
import { planProject } from "../index.ts";
import { contribute, output, writeTarget } from "./composition-fixtures.ts";

const options = { fields: { "/check": { merge: "command-chain" } } };

it.effect(
  "an empty project needs no manifest or install, even when composing executable commands",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => fs.unlink(path.join(f.project, "package.json")));
    yield* contribute(f, "tools", { check: "touch unexpected" }, options);
    const plan = yield* planProject(f.project, yield* resolveInputs(yield* f.load(["tools"]), {}));
    yield* applyPlan(plan, { approved: true });
    assert.deepEqual((yield* Effect.promise(() => fs.readdir(f.project))).toSorted(), [
      ".buttons.json",
      "config.json",
    ]);
  }),
);

it.effect(
  "shared steps coalesce, project additions survive updates and only introduced steps are withdrawn",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "one", { check: "lint && format --check" }, options);
    yield* contribute(f, "two", { check: "format --check && test" }, options);
    yield* writeTarget(f, { check: "build && lint" });
    const both = yield* f.load(["two", "one"]);
    const initial = yield* output(f, ["two", "one"]);
    assert.deepEqual(initial, { check: "build && lint && format --check && test" });
    yield* writeTarget(f, initial);
    assert.deepEqual(yield* output(f, ["one", "two"], both.bundles), initial);
    yield* writeTarget(f, { check: "build && lint && custom && format --check && test" });
    const updated = yield* output(f, ["one"], both.bundles);
    assert.deepEqual(updated, { check: "build && lint && custom && format --check" });
    yield* writeTarget(f, updated);
    assert.deepEqual(yield* output(f, [], (yield* f.load(["one"])).bundles), {
      check: "build && lint && custom",
    });
  }),
);

it.effect(
  "a missing project step becomes managed when reintroduced; duplicate ownership is ambiguous",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "one", { check: "lint" }, options);
    const prior = (yield* f.load(["one"])).bundles;
    yield* writeTarget(f, { check: "lint" });
    yield* output(f, ["one"]);
    yield* writeTarget(f, { check: "build" });
    assert.deepEqual(yield* output(f, ["one"], prior), { check: "build && lint" });
    yield* writeTarget(f, { check: "build && lint && lint" });
    yield* assertFails(output(f, [], prior), /Ambiguous duplicate/);
    yield* writeTarget(f, { check: "build && lint" });
    assert.deepEqual(yield* output(f, [], prior), { check: "build" });
  }),
);

it.effect(
  "replacement keeps its target's position and deselection restores the original step",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "one", { check: "lint" }, options);
    yield* contribute(f, "two", { check: "test" }, options);
    yield* contribute(
      f,
      "variant",
      { check: "alternate" },
      { fields: { "/check": { merge: "command-chain", replaces: "one" } } },
    );
    const ids = ["variant", "one", "two"];
    const initial = yield* output(f, ids);
    assert.deepEqual(initial, { check: "alternate && test" });
    yield* writeTarget(f, initial);
    assert.deepEqual(yield* output(f, ["one", "two"], (yield* f.load(ids)).bundles), {
      check: "lint && test",
    });
  }),
);

it.effect(
  "planning rejects conflicting step order and unsupported shell constructs",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(f, "one", { check: "lint && test" }, options);
    yield* contribute(f, "two", { check: "test && lint" }, options);
    yield* assertFails(output(f, ["one", "two"]), /Conflicting command order/);
    for (const check of [
      "exit 0",
      "cd /",
      "echo 'a && b'",
      "test || fallback",
      "build # note",
      "lint > file",
      "$(whoami)",
      "lint &&",
      42,
    ]) {
      yield* writeTarget(f, { check });
      yield* assertFails(output(f, ["one"]), /simple commands/);
    }
    yield* contribute(f, "bad", { check: "lint; test" }, options);
    yield* assertFails(f.load(["bad"]), /simple commands/);
  }),
);

it.effect(
  "cleanup removes only introduced empty fields and containers",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* contribute(
      f,
      "one",
      { existing: { check: "lint" }, added: { items: ["dist"] }, empty: [], check: "test" },
      {
        fields: {
          ...options.fields,
          "/existing/check": { merge: "command-chain" },
          "/added/items": { merge: "append-unique" },
          "/empty": { merge: "append-unique" },
        },
      },
    );
    const base = { existing: {}, empty: [], check: "" };
    yield* writeTarget(f, base);
    yield* writeTarget(f, yield* output(f, ["one"]));
    assert.deepEqual(yield* output(f, [], (yield* f.load(["one"])).bundles), base);
  }),
);
