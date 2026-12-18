import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails, encodeJson, json } from "../../../../tests/shared/assertions.ts";
import { fixture, revision, snapshot } from "../../../../tests/shared/fixtures.ts";
import { loadPreviousIntent } from "../../policy/index.ts";
import type { SourceStore } from "../../sources/index.ts";
import { Cancelled, setup } from "../index.ts";
import { dialogue } from "./workflow-fixtures.ts";
it.effect(
  "first use does not select an implicit policy",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const d = dialogue();
    const before = yield* Effect.promise(() => snapshot(f.project));
    const report = yield* setup({
      interactive: true,
      projectRoot: f.project,
      presentation: d.ui,
      sources: f.store,
    });
    assert.equal(report.status, "no-sources");
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    assert.deepEqual(d.notes, [{ kind: "no-sources" }]);
  }),
);
it.effect(
  "add preserves other sources, reruns stay pinned, and removal uses the same combined plan",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    let tip = revision.commit;
    const fetched: string[] = [];
    const store: SourceStore = {
      resolve: (repository, commit) => {
        fetched.push(`${repository}@${commit ?? "latest"}`);
        return Effect.succeed({
          repository: repository.toLowerCase(),
          commit: commit ?? tip,
          root: f.policy,
        });
      },
    };
    const perform = Effect.fnUntraced(function* (
      command?: "add" | "update" | "remove",
      repository?: string,
      approve: boolean = true,
    ) {
      const d = dialogue({
        selections: { "example/fork": ["base"], "other/policy": ["base"] },
        approve,
      });
      const report = yield* setup({
        interactive: true,
        projectRoot: f.project,
        presentation: d.ui,
        sources: store,
        ...(command === undefined ? {} : { command }),
        ...(repository === undefined ? {} : { repository }),
      });
      return { report, d };
    });
    yield* perform("add", "Example/Fork");
    yield* perform("add", "other/policy");
    assert.equal((yield* loadPreviousIntent(f.project))?.sources.length, 2);
    fetched.length = 0;
    tip = "b".repeat(40);
    yield* perform();
    assert.ok(fetched.every((entry) => !entry.endsWith("latest")));
    yield* perform("update", "example/fork");
    let state = yield* loadPreviousIntent(f.project);
    assert.equal(
      state?.sources.find((source) => source.repository === "example/fork")?.commit,
      tip,
    );
    assert.equal(
      state?.sources.find((source) => source.repository === "other/policy")?.commit,
      revision.commit,
    );
    const before = yield* Effect.promise(() => snapshot(f.project));
    yield* perform("remove", "example/fork", false);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    yield* perform("remove", "example/fork");
    state = yield* loadPreviousIntent(f.project);
    assert.deepEqual(
      state?.sources.map((source) => source.repository),
      ["other/policy"],
    );
  }),
);
it.effect(
  "hidden dependency inclusion is explained and deselecting its explicit checkbox retains it",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("shared", { name: "Shared", hidden: true, requires: [] }));
    yield* Effect.promise(() => f.add("top", { name: "Top", requires: ["shared"] }));
    const d = dialogue({ selections: { "example/fork": ["top"] } });
    yield* setup({
      interactive: true,
      projectRoot: f.project,
      command: "add",
      repository: "example/fork",
      sources: f.store,
      presentation: d.ui,
    });
    assert.equal(d.shown[0]?.ids.includes("shared"), false);
    assert.ok(
      d.notes.some(
        (note) =>
          note.kind === "included-dependency" &&
          note.bundle === "example/fork:shared" &&
          note.requiredBy.includes("example/fork:top"),
      ),
    );
    assert.deepEqual((yield* loadPreviousIntent(f.project))?.sources[0]?.bundles, ["top"]);
  }),
);
it.effect(
  "cancellation, declined plans, and noninteractive misuse make no project changes",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const before = yield* Effect.promise(() => snapshot(f.project));
    const d = dialogue({ approve: false });
    const options = {
      interactive: true,
      projectRoot: f.project,
      command: "add" as const,
      repository: "example/fork",
      sources: f.store,
      presentation: d.ui,
    };
    assert.equal((yield* setup(options)).status, "declined");
    yield* assertFails(setup({ ...options, interactive: false }), /terminal/);
    yield* Effect.flip(
      setup({ ...options, presentation: { ...d.ui, choices: () => Effect.fail(new Cancelled()) } }),
    );
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
it.effect(
  "updates retain valid explicit selections and saved answers without reopening the picker",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("extra", {
        name: "Extra",
        inputs: [
          {
            id: "label",
            prompt: "Label?",
            type: "string",
            destination: { file: "config.json", field: ["label"] },
          },
        ],
      }),
    );
    yield* Effect.promise(() => f.write("extra/files/config.json", { label: "authored" }));
    const first = dialogue({
      selections: { "example/fork": ["extra"] },
      answers: { "example/fork:extra/label": "saved" },
    });
    const options = {
      interactive: true,
      projectRoot: f.project,
      sources: f.store,
      presentation: first.ui,
    };
    yield* setup({ ...options, command: "add", repository: "example/fork" });
    const next = dialogue();
    const sources: SourceStore = {
      resolve: (repository, commit) =>
        Effect.succeed({ repository, commit: commit ?? "b".repeat(40), root: f.policy }),
    };
    yield* setup({ ...options, command: "update", presentation: next.ui, sources });
    assert.deepEqual(next.shown, []);
    assert.deepEqual(next.questions, []);
    const saved = yield* loadPreviousIntent(f.project);
    assert.deepEqual(saved?.sources[0]?.bundles, ["extra"]);
    assert.deepEqual(saved?.sources[0]?.answers, { extra: { label: "saved" } });
  }),
);
it.effect(
  "an update cannot silently drop a selected bundle that becomes dependency-only",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("extra", { name: "Extra" }));
    const first = dialogue({ selections: { "example/fork": ["extra"] } });
    const options = {
      interactive: true,
      projectRoot: f.project,
      sources: f.store,
      presentation: first.ui,
    };
    yield* setup({ ...options, command: "add", repository: "example/fork" });
    const nextRoot = path.join(f.root, "next-policy");
    yield* Effect.promise(() => fs.cp(f.policy, nextRoot, { recursive: true }));
    const declaration = path.join(nextRoot, "extra/bundle.json");
    yield* Effect.promise(() =>
      fs.writeFile(
        declaration,
        encodeJson({ name: "Extra", description: "Now dependency-only", hidden: true }),
      ),
    );
    const sources: SourceStore = {
      resolve: (repository, commit) =>
        Effect.succeed({
          repository,
          commit: commit ?? "b".repeat(40),
          root: commit === revision.commit ? f.policy : nextRoot,
        }),
    };
    const before = yield* Effect.promise(() => snapshot(f.project));
    const declined = dialogue({ selections: { "example/fork": ["base"] }, approve: false });
    assert.equal(
      (yield* setup({ ...options, command: "update", sources, presentation: declined.ui })).status,
      "declined",
    );
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    assert.ok(
      declined.notes.some(
        (note) => note.kind === "retired-selections" && note.ids.includes("extra"),
      ),
    );
    const accepted = dialogue({ selections: { "example/fork": ["base"] } });
    yield* setup({ ...options, command: "update", sources, presentation: accepted.ui });
    assert.deepEqual((yield* loadPreviousIntent(f.project))?.sources[0]?.bundles, ["base"]);
  }),
);

it.effect(
  "answers drive suggestions, conditional fields and notes, and cleanup at the previous path",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    const when = { input: "enabled", equals: true };
    const lookup = { file: "project.json", format: "jsonc", field: "/folder" };
    yield* Effect.promise(async () => {
      await f.write("base/files/config.json", {
        folder: "@@base:folder@@",
        enabled: "@@base:enabled@@",
        tools: "@@base:tools@@",
        strategy: "@@base:strategy@@",
      });
      await f.write("base/files/local.json", { managed: true });
      await f.add("base", {
        inputs: [
          { id: "folder", prompt: "Folder", type: "path", default: "default", suggestFrom: lookup },
          { id: "enabled", prompt: "Enable", type: "boolean", default: true },
          {
            id: "tools",
            prompt: "Tools",
            type: "multiselect",
            options: ["a", "b"],
            default: ["a"],
            when,
          },
          {
            id: "strategy",
            prompt: "Strategy",
            type: "choice",
            options: ["single", "multi"],
            default: "single",
            suggestFrom: { ...lookup, field: "/items/0", ifPresent: "multi" },
            skipIfPresent: { ...lookup, file: "config.json", field: "/strategy" },
          },
        ],
        notes: [{ message: "Install tools", when }],
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: { "/tools": { when }, "/strategy": { mode: "seed" } },
          },
          {
            source: "files/local.json",
            target: "@@base:folder@@/local.json",
            operation: "compose",
            format: "json",
            when,
          },
        ],
      });
      await fs.writeFile(
        path.join(f.project, "project.json"),
        '// Project\n{"folder":"custom/","items":[{}]}',
      );
    });
    const perform = Effect.fnUntraced(function* (answers: Record<string, boolean | string>) {
      const d = dialogue({ selections: { "example/fork": ["base"] }, answers });
      const report = yield* setup({
        interactive: true,
        command: "add",
        repository: "example/fork",
        projectRoot: f.project,
        presentation: d.ui,
        sources: f.store,
      });
      assert.ok(report.status === "completed");
      return {
        questions: d.questions,
        notes: report.notes,
        files: yield* Effect.promise(() => snapshot(f.project)),
      };
    });
    const first = yield* perform({});
    assert.equal(first.notes?.[0]?.message, "Install tools");
    assert.deepEqual(json(first.files["config.json"] ?? ""), {
      folder: "custom",
      enabled: true,
      tools: ["a"],
      strategy: "multi",
    });
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "custom/local.json"), '{"keep":true,"managed":true}'),
    );
    const moved = yield* perform({ "example/fork:base/folder": "new" });
    assert.deepEqual(json(moved.files["custom/local.json"] ?? ""), { keep: true });
    assert.deepEqual(json(moved.files["new/local.json"] ?? ""), { managed: true });
    const off = yield* perform({ "example/fork:base/enabled": false });
    assert.deepEqual(off.questions, ["example/fork:base/folder", "example/fork:base/enabled"]);
    assert.deepEqual(off.notes, []);
    assert.deepEqual(json(off.files["config.json"] ?? ""), {
      enabled: false,
      folder: "new",
      strategy: "multi",
    });
    assert.deepEqual(json(off.files["new/local.json"] ?? ""), {});
  }),
);
