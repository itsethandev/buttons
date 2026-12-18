import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails, object } from "../../../../tests/shared/assertions.ts";
import { fixture, revision } from "../../../../tests/shared/fixtures.ts";
import {
  discoverPolicy,
  enumerateInputs,
  loadPolicy,
  qualifiedAnswers,
  resolveInputs,
} from "../index.ts";
const input = {
  id: "stylesheet",
  prompt: "Stylesheet?",
  type: "path",
  default: "src/default.css",
  destination: { file: "config.json", field: ["stylesheet"] },
};
const setup = (t: Parameters<typeof fixture>[0]) =>
  Effect.promise(async () => {
    const f = await fixture(t);
    await f.add("extra", { name: "Extra", inputs: [input] });
    await f.write("extra/files/config.json", { stylesheet: "placeholder" });
    return f;
  });
const runner = {
  id: "runner",
  prompt: "Which runner?",
  type: "choice",
  options: ["first run", "second run"],
  default: "first run",
};

it.effect("one choice binds repeated commands and text in a dependent bundle", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("base", { inputs: [runner] });
      await f.add("extra");
      await f.write("extra/files/check", "@@base:runner@@ ci\n");
      await f.write("extra/files/tasks.json", {
        check: "@@base:runner@@ lint && @@base:runner@@ test",
      });
    });
    const loaded = yield* f.load(["extra"]);
    assert.equal((yield* enumerateInputs(loaded)).length, 1);
    yield* assertFails(
      resolveInputs(loaded, { "example/fork:base": { runner: "arbitrary command" } }),
      /requires one of/,
    );
    const resolved = yield* resolveInputs(loaded, {
      "example/fork:base": { runner: "second run" },
    });
    const files = resolved.policy.bundles.find((bundle) => bundle.id === "extra")?.files;
    assert.equal(files?.find((file) => file.path === "check")?.content, "second run ci\n");
    const task = files?.find((file) => file.path === "tasks.json");
    assert.ok(task?.format === "json");
    assert.deepEqual(task.value, { check: "second run lint && second run test" });
    assert.equal((yield* enumerateInputs(loaded, resolved.intent))[0]?.initialValue, "second run");
  }),
);

it.effect(
  "choice references require a declared dependency and cannot expand free-form answers",
  (t) =>
    Effect.gen(function* () {
      const f = yield* setup(t);
      yield* Effect.promise(() => f.add("base", { inputs: [runner] }));
      yield* Effect.promise(() => f.write("extra/files/check", "@@extra:stylesheet@@"));
      yield* assertFails(f.load(["extra"]), /Expected a choice/);
      yield* Effect.promise(() => f.write("extra/files/check", "@@base:runner@@ test"));
      yield* Effect.promise(() => f.add("extra", { requires: [] }));
      yield* assertFails(f.load(["extra", "base"]), /direct requirement/);
      yield* Effect.promise(() => f.add("base", { inputs: [{ ...runner, default: "other" }] }));
      yield* assertFails(f.load(), /Default must be one/);
    }),
);
it.effect("input defaults are suggestions, not implicit headless answers", (t) =>
  Effect.gen(function* () {
    const f = yield* setup(t);
    const loaded = yield* f.load(["extra"]);
    assert.equal((yield* enumerateInputs(loaded))[0]?.initialValue, "src/default.css");
    const missing = yield* Effect.flip(resolveInputs(loaded, {}));
    assert.match(missing.message, /Missing explicit/);
    const resolved = yield* resolveInputs(loaded, {
      "example/fork:extra": { stylesheet: "src/app.css" },
    });
    const file = resolved.policy.bundles.find((bundle) => bundle.id === "extra")?.files[0];
    assert.equal(file?.format === "json" && object(file.value).stylesheet, "src/app.css");
    assert.deepEqual(resolved.intent.sources[0]?.bundles, ["extra"]);
    assert.deepEqual(resolved.intent.sources[0]?.answers, {
      extra: { stylesheet: "src/app.css" },
    });
    assert.equal((yield* enumerateInputs(loaded, resolved.intent))[0]?.initialValue, "src/app.css");
  }),
);
it.effect.each([1, false, "../bad.css", "/absolute", "C:\\bad"])(
  "invalid path answer %s",
  (answer, t) =>
    Effect.gen(function* () {
      const f = yield* setup(t);
      const loaded = yield* f.load(["extra"]);
      const error = yield* Effect.flip(
        resolveInputs(loaded, { "example/fork:extra": { stylesheet: answer } }),
      );
      assert.match(error.message, /requires/);
    }),
);
it.effect(
  "stale/unknown answers fail headless resolution; invalid saved answers prompt again",
  (t) =>
    Effect.gen(function* () {
      const f = yield* setup(t);
      const loaded = yield* f.load(["extra"]);
      const stale = yield* Effect.flip(
        resolveInputs(loaded, { "example/fork:base": { stale: "x" } }),
      );
      assert.match(stale.message, /not declared/);
      const previous = {
        schemaVersion: 2 as const,
        sources: [{ ...f.config(["extra"]), answers: { extra: { stylesheet: false } } }],
      };
      assert.equal((yield* enumerateInputs(loaded, previous))[0]?.initialValue, "src/default.css");
    }),
);
it.effect("same bundle and input IDs in different sources remain independent", (t) =>
  Effect.gen(function* () {
    const f = yield* setup(t);
    const a = yield* f.load(["extra"]);
    const b = yield* loadPolicy(f.policy, ["extra"], { ...revision, repository: "other/policy" });
    const sources = [
      { ...f.config(["extra"]), answers: { extra: { stylesheet: "a.css" } } },
      {
        ...f.config(["extra"]),
        repository: "other/policy",
        answers: { extra: { stylesheet: "b.css" } },
      },
    ];
    const resolved = yield* resolveInputs(
      {
        root: a.root,
        sources: [...a.sources, ...b.sources],
        bundles: [...a.bundles, ...b.bundles],
      },
      qualifiedAnswers(sources),
    );
    assert.equal(resolved.intent.sources[0]?.answers.extra?.stylesheet, "a.css");
    assert.equal(resolved.intent.sources[1]?.answers.extra?.stylesheet, "b.css");
  }),
);
it.effect.each(["json", "jsonc"] as const)(
  "input destinations use declared %s format, not filename extensions",
  (format, t) =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(async () => {
        const fixtureForFormat = await fixture(t);
        await fixtureForFormat.write(
          "base/files/settings",
          `${format === "jsonc" ? "// Settings\n" : ""}{"items":[{"label":"authored"}]}`,
        );
        await fixtureForFormat.add("base", {
          name: "Base",
          files: [{ source: "files/settings", target: "settings", operation: "compose", format }],
          inputs: [
            {
              ...input,
              type: "string",
              default: "default",
              destination: { file: "settings", field: ["items", 0, "label"] },
            },
          ],
        });
        return fixtureForFormat;
      });
      const loaded = yield* f.load();
      const resolved = yield* resolveInputs(loaded, {
        "example/fork:base": { stylesheet: "chosen" },
      });
      const file = resolved.policy.bundles[0]?.files[0];
      assert.ok(file !== undefined && file.format !== "text");
      assert.deepEqual(file.value, { items: [{ label: "chosen" }] });
    }),
);
it.effect("input fields must exist and overlapping bindings fail", (t) =>
  Effect.gen(function* () {
    const f = yield* setup(t);
    yield* Effect.promise(() => f.add("extra", { inputs: [input, { ...input, id: "other" }] }));
    const overlap = yield* Effect.flip(f.load(["extra"]));
    assert.match(overlap.message, /Overlapping input destinations/);
    yield* Effect.promise(() =>
      f.add("extra", {
        inputs: [{ ...input, destination: { file: "config.json", field: ["missing"] } }],
      }),
    );
    const missing = yield* Effect.flip(f.load(["extra"]));
    assert.match(missing.message, /must exist/);
  }),
);
it.effect("selected input destinations reject ancestor bindings and invalid array traversal", (t) =>
  Effect.gen(function* () {
    const f = yield* setup(t);
    yield* Effect.promise(async () => {
      await f.write("extra/files/config.json", { items: [{ label: "authored" }] });
      await f.add("extra", {
        inputs: [
          { ...input, destination: { file: "config.json", field: ["items"] } },
          {
            ...input,
            id: "label",
            destination: { file: "config.json", field: ["items", 0, "label"] },
          },
        ],
      });
    });
    const overlap = yield* Effect.flip(f.load(["extra"]));
    assert.match(overlap.message, /Overlapping input destinations/);
    for (const field of [
      ["items", "0", "label"],
      ["items", 1],
    ]) {
      yield* Effect.promise(() =>
        f.add("extra", { inputs: [{ ...input, destination: { file: "config.json", field } }] }),
      );
      const missing = yield* Effect.flip(f.load(["extra"]));
      assert.match(missing.message, /must exist/);
    }
  }),
);
it.effect("discovery and unselected bundles do not read input destination content", (t) =>
  Effect.gen(function* () {
    const f = yield* setup(t);
    yield* Effect.promise(() => f.write("extra/files/config.json", "invalid JSON"));
    const catalog = yield* discoverPolicy(f.policy, revision.repository);
    assert.equal(catalog.bundles.length, 2);
    assert.equal((yield* f.load()).bundles.length, 1);
    yield* Effect.flip(f.load(["extra"]));
  }),
);

it.effect("headless answers require exactly the active inputs and safe resolved paths", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    const when = { input: "enabled", equals: true };
    yield* Effect.promise(async () => {
      await f.write("base/files/settings.json", { tools: "@@base:tools@@" });
      await f.add("base", {
        inputs: [
          { id: "enabled", type: "boolean", prompt: "Enable" },
          { id: "tools", type: "multiselect", options: ["a", "b"], prompt: "Tools", when },
          { id: "target", type: "path", prompt: "Target", when },
        ],
        files: [
          {
            source: "files/settings.json",
            target: "@@base:target@@",
            operation: "compose",
            format: "json",
            when,
          },
        ],
      });
    });
    const loaded = yield* f.load();
    const resolve = (answers: object) => resolveInputs(loaded, { "example/fork:base": answers });
    assert.equal((yield* resolve({ enabled: false })).policy.bundles[0]?.files.length, 0);
    yield* assertFails(resolve({ enabled: false, tools: ["a"] }), /not declared/);
    yield* assertFails(resolve({ enabled: true }), /Missing explicit/);
    for (const tools of [[], ["c"], ["a", "a"]]) {
      yield* assertFails(
        resolve({ enabled: true, tools, target: "config.json" }),
        /requires unique/,
      );
    }
    for (const target of ["../config.json", ".BUTTONS.json", ".git/config"]) {
      yield* assertFails(resolve({ enabled: true, tools: ["a"], target }), /safe/i);
    }
  }),
);

it.effect("free-form inputs cannot supply command steps or control earlier prompts", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    const command = { id: "command", prompt: "Command?", type: "string" };
    yield* Effect.promise(async () => {
      await f.write("base/files/tasks.json", { check: "@@base:command@@" });
      await f.add("base", {
        inputs: [command],
        files: [
          {
            source: "files/tasks.json",
            target: "tasks.json",
            operation: "compose",
            format: "json",
            fields: { "/check": { merge: "command-chain" } },
          },
        ],
      });
    });
    yield* assertFails(f.load(), /Expected a choice/);
    yield* Effect.promise(() =>
      f.add("base", {
        inputs: [{ ...runner, when: { input: "command", equals: "check" } }, command],
      }),
    );
    yield* assertFails(f.load(), /earlier input/);
  }),
);

it.effect("text seeds encode answers as JSON literals without expanding nested placeholders", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    const file = { source: "files/config", target: "config", operation: "seed" };
    yield* Effect.promise(async () => {
      await f.write("base/files/config", "const name = @@base:name|json@@;");
      await f.add("base", {
        inputs: [{ id: "name", type: "string", prompt: "Name?" }],
        files: [file],
      });
    });
    const name = '";\n@@base:name@@';
    const resolved = yield* resolveInputs(yield* f.load(), { "example/fork:base": { name } });
    assert.equal(
      resolved.policy.bundles[0]?.files[0]?.content,
      'const name = "\\";\\n@@base:name@@";',
    );
    yield* Effect.promise(() =>
      f.add("base", {
        inputs: [{ id: "name", type: "string", prompt: "Name?" }],
        files: [{ ...file, executable: true }],
      }),
    );
    yield* assertFails(f.load(), /Expected a choice/);
  }),
);

it.effect(
  "multiselect conditions filter commands before substitution, even with no selections",
  (t) =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture(t));
      const choices = {
        id: "tools",
        type: "multiselect",
        options: ["extra"],
        prompt: "Tools?",
        allowEmpty: true,
      };
      const when = { input: "tools", contains: "extra" };
      const field = { merge: "command-chain", stepWhen: { "@@base:runner@@ extra": when } };
      const file = {
        source: "files/tasks.json",
        target: "tasks.json",
        operation: "compose",
        format: "json",
        fields: { "/all": field, "/optional": field },
      };
      yield* Effect.promise(async () => {
        await f.write("base/files/tasks.json", {
          all: "first && @@base:runner@@ extra",
          optional: "@@base:runner@@ extra",
        });
        await f.add("base", { inputs: [runner, choices], files: [file] });
      });
      const policy = yield* f.load();
      const answer = Effect.fnUntraced(function* (tools: string[]) {
        const resolved = yield* resolveInputs(policy, {
          "example/fork:base": { runner: "second run", tools },
        });
        const tasks = resolved.policy.bundles[0]?.files[0];
        assert.ok(tasks?.format === "json");
        return tasks.value;
      });
      assert.deepEqual(yield* answer([]), { all: "first" });
      assert.deepEqual(yield* answer(["extra"]), {
        all: "first && second run extra",
        optional: "second run extra",
      });
      yield* Effect.promise(() =>
        f.add("base", { inputs: [runner, { ...choices, options: ["other"] }], files: [file] }),
      );
      yield* assertFails(f.load(), /matching condition/);
    }),
);
