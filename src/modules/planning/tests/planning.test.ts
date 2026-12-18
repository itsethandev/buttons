import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails, json } from "../../../../tests/shared/assertions.ts";
import { manifest, defined } from "../../../../tests/shared/assertions.ts";
import { fixture, revision, snapshot } from "../../../../tests/shared/fixtures.ts";
import { applyPlan } from "../../application/index.ts";
import {
  loadPreviousIntent,
  loadPolicy,
  resolveInputs,
  type LoadedPolicy,
} from "../../policy/index.ts";
import { planProject, type ChangePlan } from "../index.ts";

const content = (artifact: ChangePlan, relative: string) => {
  const file = artifact.files.find((candidate) => candidate.path === relative)?.after;
  assert.ok(file?.kind === "file");
  return Buffer.from(file.base64, "base64").toString();
};
const apply = (artifact: ChangePlan) => applyPlan(artifact, { approved: true });
it.effect("an alternate config blocks seeds and invalidates plans made before it existed", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("extra");
      await f.write("extra/files/settings.json", { value: true });
      await f.add("extra", {
        files: [
          {
            source: "files/settings.json",
            target: "settings.json",
            operation: "compose",
            format: "json",
            defaultMode: "seed",
            unlessExists: "settings.ts",
          },
        ],
      });
    });
    const loaded = yield* f.load(["extra"]);
    const original = yield* plan(f.project, loaded);
    assert.deepEqual(json(content(original, "settings.json")), { value: true });
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "settings.ts"), "export default {};"),
    );
    yield* assertFails(apply(original), /changed since planning/);
    const updated = yield* plan(f.project, loaded);
    assert.equal(updated.files.find((file) => file.path === "settings.json")?.kind, "noop");
  }),
);
const plan = Effect.fnUntraced(function* (
  project: string,
  policy: LoadedPolicy,
  prior?: LoadedPolicy,
) {
  return yield* planProject(project, yield* resolveInputs(policy, {}), {
    managed: (yield* loadPreviousIntent(project))?.managed,
    previousBundles: prior?.bundles ?? [],
  });
});
it.effect(
  "active guides share one index and note, return after deletion and leave with their selection",
  (t) =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(async () => {
        await f.add("base", {
          guides: [{ source: "guides/start.md", when: { selected: "extra" } }],
        });
        await f.write("base/guides/start.md", "# Start here\n");
        await f.add("extra", { name: "Extra", guides: [{ source: "guides/start.md" }] });
        await f.write("extra/guides/start.md", "# Another [guide]\n");
        await f.write("extra/files/.buttons/local.md", "Separate contribution");
      });
      const active = yield* f.load(["extra"]);
      const initial = yield* plan(f.project, active);
      const index = content(initial, ".buttons/README.md");
      assert.ok(index.includes("[Start here](guides/example/fork/base/start.md)"));
      assert.ok(index.includes("[Another \\[guide\\]](guides/example/fork/extra/start.md)"));
      assert.equal(content(initial, ".buttons/local.md"), "Separate contribution");
      const report = yield* apply(initial);
      assert.equal(report.notes.length, 1);
      assert.ok(defined(report.notes[0]).message.includes(".buttons/README.md"));
      const guide = ".buttons/guides/example/fork/base/start.md";
      yield* Effect.promise(() => fs.unlink(path.join(f.project, guide)));
      const rerun = yield* plan(f.project, active, active);
      assert.equal(content(rerun, guide), "# Start here\n");
      yield* apply(rerun);
      const removed = yield* plan(f.project, yield* f.load(), active);
      assert.deepEqual(removed.notes, []);
      assert.equal(removed.files.find((file) => file.path === guide)?.kind, "removal");
      assert.equal(
        removed.files.find((file) => file.path === ".buttons/README.md")?.kind,
        "removal",
      );
    }),
);

it.effect(
  "identically named guides from different sources have distinct links and bound paths",
  (t) =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(async () => {
        await f.add("base", {
          inputs: [{ id: "dir", type: "path", prompt: "Directory?" }],
          guides: [{ source: "guides/start.md" }],
        });
        await f.write("base/guides/start.md", "# Start\nUse `@@base:dir@@`.");
      });
      const a = yield* f.load();
      const b = yield* loadPolicy(f.policy, ["base"], { ...revision, repository: "another/fork" });
      const resolved = yield* resolveInputs(
        { ...a, bundles: [...a.bundles, ...b.bundles], sources: [...a.sources, ...b.sources] },
        {
          "example/fork:base": { dir: "src/a" },
          "another/fork:base": { dir: "src/b" },
        },
      );
      const result = yield* planProject(f.project, resolved);
      for (const [owner, dir] of Object.entries({ example: "src/a", another: "src/b" })) {
        const relative = `guides/${owner}/fork/base/start.md`;
        assert.ok(content(result, ".buttons/README.md").includes(`(${relative})`));
        assert.equal(content(result, `.buttons/${relative}`), `# Start\nUse \`${dir}\`.`);
      }
    }),
);
it.effect(
  "plans capture notes from selected bundles and dependencies, retain them on reruns, and omit deselected notes",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("base", { name: "Shared tools", note: "**Review** the generated configuration." }),
    );
    yield* Effect.promise(() =>
      f.add("extra", { name: "Extra tools", note: "Read docs/guide.md." }),
    );
    yield* Effect.promise(() => f.add("unused", { name: "Unused", note: "Do not show this." }));
    const loaded = yield* f.load(["extra"]);
    const initial = yield* plan(f.project, loaded);
    const expected = [
      {
        bundle: "example/fork:base",
        name: "Shared tools",
        message: "**Review** the generated configuration.",
      },
      { bundle: "example/fork:extra", name: "Extra tools", message: "Read docs/guide.md." },
    ];
    assert.deepEqual(initial.notes, expected);
    const report = yield* apply(initial);
    assert.deepEqual(report.notes, expected);
    const rerun = yield* plan(f.project, loaded, loaded);
    assert.ok(rerun.files.every((file) => file.kind === "noop"));
    assert.deepEqual((yield* apply(rerun)).notes, expected);
    assert.deepEqual((yield* plan(f.project, yield* f.load([]), loaded)).notes, []);
  }),
);
it.effect(
  "seed, compose, replace and removal respect declared ownership and preserve unrelated data",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("docs", {
        name: "Docs",
        requires: [],
        files: [
          { source: "files/readme.md", target: "docs/guide.md", operation: "seed" },
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: { "/ignore": { merge: "append-unique" } },
          },
          {
            source: "files/workflow.yml",
            target: ".github/workflows/check.yml",
            operation: "replace",
          },
        ],
      }),
    );
    yield* Effect.promise(() => fs.mkdir(path.join(f.policy, "docs/files")));
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.policy, "docs/files/readme.md"), "starter\n"),
    );
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(f.policy, "docs/files/config.json"),
        '{"rules":{"managed":"error"},"ignore":["dist"]}',
      ),
    );
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.policy, "docs/files/workflow.yml"), "name: quality\n"),
    );
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(f.project, "config.json"),
        '{"rules":{"unrelated":true,"managed":"off"},"ignore":["local"]}',
      ),
    );
    const loaded = yield* f.load(["docs"]);
    const before = yield* Effect.promise(() => snapshot(f.project));
    const initial = yield* plan(f.project, loaded);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    assert.deepEqual(json(content(initial, "config.json")), {
      ignore: ["local", "dist"],
      rules: { managed: "error", unrelated: true },
    });
    yield* apply(initial);
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "docs/guide.md"), "project-owned\n"),
    );
    const rerun = yield* plan(f.project, loaded, loaded);
    assert.ok(rerun.files.every((file) => file.kind === "noop"));
    const cleanup = yield* plan(f.project, yield* f.load([]), loaded);
    assert.equal(
      cleanup.files.find((file) => file.path === ".github/workflows/check.yml")?.kind,
      "removal",
    );
    yield* apply(cleanup);
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "docs/guide.md"), "utf8")),
      "project-owned\n",
    );
    assert.deepEqual(
      json(yield* Effect.promise(() => fs.readFile(path.join(f.project, "config.json"), "utf8"))),
      {
        ignore: ["local"],
        rules: { unrelated: true },
      },
    );
  }),
);
it.effect(
  "updates remove old declarations even when a bundle remains selected",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.write("base/files/package.json", {
        scripts: { check: "echo old", retired: "echo retired" },
        devDependencies: { old: "1" },
      }),
    );
    const old = yield* f.load();
    yield* apply(yield* plan(f.project, old));
    yield* Effect.promise(() =>
      f.write("base/files/package.json", {
        scripts: { check: "echo new" },
        devDependencies: { current: "2" },
      }),
    );
    const current = yield* f.load();
    const next = yield* plan(f.project, current, old);
    const pkg = manifest(content(next, "package.json"));
    assert.equal(pkg.devDependencies.old, undefined);
    assert.equal(pkg.devDependencies.current, "2");
    assert.equal(pkg.scripts.retired, undefined);
    assert.match(defined(pkg.scripts.check), /echo new/);
  }),
);
it.effect(
  "multiple sources compose independent contributions; identical dependencies coalesce",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.write("base/files/package.json", { scripts: {}, devDependencies: { shared: "1" } }),
    );
    const a = yield* f.load();
    const b = yield* loadPolicy(f.policy, ["base"], { ...revision, repository: "other/policy" });
    const combined = {
      root: a.root,
      sources: [...a.sources, ...b.sources],
      bundles: [...a.bundles, ...b.bundles],
    };
    const forward = yield* plan(f.project, combined);
    const reverse = yield* plan(f.project, {
      ...combined,
      bundles: combined.bundles.toReversed(),
      sources: combined.sources.toReversed(),
    });
    // State ordering is canonical too.
    assert.deepEqual(forward, reverse);
    assert.equal(manifest(content(forward, "package.json")).devDependencies.shared, "1");
    yield* Effect.promise(() =>
      f.write("base/files/package.json", { devDependencies: { shared: "2" } }),
    );
    const conflict = yield* loadPolicy(f.policy, ["base"], {
      ...revision,
      repository: "other/policy",
    });
    yield* assertFails(
      plan(f.project, { ...combined, bundles: [...a.bundles, ...conflict.bundles] }),
      /Incompatible contributions/,
    );
  }),
);
it.effect(
  "target symlinks and parent symlinks are rejected before planning writes",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      fs.symlink(path.join(f.root, "outside"), path.join(f.project, ".oxlintrc.json")),
    );
    yield* assertFails(plan(f.project, yield* f.load()), /symlink|regular/i);
  }),
);
