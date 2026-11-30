import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import {
  assertFails,
  defined,
  json,
  manifest as parseManifest,
} from "../../../../tests/shared/assertions.ts";
import { fixture, snapshot } from "../../../../tests/shared/fixtures.ts";
import { loadPolicy, resolveInputs, type PolicySelections } from "../../policy/index.ts";
import { planProject, type ChangePlan, type PlanOptions, type PackageManager } from "../index.ts";
import { createScriptRunner } from "./script-runner.ts";
const run = Effect.runPromise;
const empty: PolicySelections = ["base"];
function content(plan: ChangePlan): string {
  const after = defined(plan.files.find((file) => file.path === "package.json")).after;
  assert.equal(after.kind, "file");
  return Buffer.from(after.base64, "base64").toString("utf8");
}
const manifest = (plan: ChangePlan) => parseManifest(content(plan));
async function setup(t: Parameters<typeof fixture>[0]) {
  const f = await fixture(t);
  await f.add("base", { name: "TypeScript" });
  const plan = Effect.fnUntraced(function* (
    selections: PolicySelections = empty,
    manager: PackageManager = "npm",
    options: Partial<PlanOptions> = {},
  ) {
    const resolved = yield* resolveInputs(yield* f.load(selections), {});
    return yield* planProject(f.project, resolved, { ...options, manager });
  });
  const writeScripts = async (scripts: Record<string, string>) =>
    await fs.writeFile(
      path.join(f.project, "package.json"),
      JSON.stringify({ name: "fixture", scripts }),
    );
  // Test-only materialization of planned bytes, not a production application adapter.
  const materialize = async (p: ChangePlan) => {
    for (const file of p.files) {
      if (file.after.kind === "file") {
        await fs.mkdir(path.dirname(path.join(f.project, file.path)), { recursive: true });
        await fs.writeFile(
          path.join(f.project, file.path),
          Buffer.from(file.after.base64, "base64"),
        );
      }
    }
  };
  const runScript = await createScriptRunner(f.root, f.project);
  const execute = (p: ChangePlan, name: string) => runScript(defined(manifest(p).scripts[name]));
  return { ...f, plan, writeScripts, materialize, execute };
}
it("check and prepare compose in bundle order, deduplicate exact strings and retain unrelated scripts", async (t) => {
  const f = await setup(t);
  await f.add("base", {
    name: "Base",
    scripts: { check: "printf 'base\\n'", prepare: "printf 'base\\n'" },
  });
  await f.add("z", {
    name: "Z",
    scripts: { check: "printf 'z\\n'", prepare: "printf 'z\\n'" },
  });
  await f.add("a", {
    name: "A",
    scripts: { check: "printf 'base\\n'", prepare: "printf 'a\\n'" },
  });
  await f.add("ci", {
    name: "CI",
    scripts: { check: "printf 'ci\\n'", prepare: "printf 'ci\\n'" },
  });
  const selections = ["base", "z", "a", "ci"];
  const before = await snapshot(f.project);
  const p = await run(f.plan(selections));
  assert.equal(p.complete, true);
  assert.equal(p.requiresConfirmation, false);
  assert.equal(manifest(p).scripts.install, "exit 99");
  assert.deepEqual(await snapshot(f.project), before, "planning is read-only");
  assert.deepEqual(p, await run(f.plan(["ci", "a", "base", "z"])));
  await f.materialize(p);
  for (const [name, expected] of [
    ["check", "base\nci\nz\n"],
    ["prepare", "base\na\nci\nz\n"],
  ] as const) {
    const result = f.execute(p, name);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const rerun = await run(f.plan(selections));
  assert.ok(rerun.files.every((file) => file.kind === "noop"));
  assert.equal(rerun.requiresConfirmation, false);
});
it("only exact duplicates collapse; equivalent but different strings still execute", async (t) => {
  const f = await setup(t);
  await f.add("base", { name: "Base", scripts: { check: "printf x" } });
  await f.add("a", { name: "A", scripts: { check: "printf x " } });
  await f.add("b", { name: "B", scripts: { check: "printf x" } });
  const p = await run(f.plan(["base", "b", "a"]));
  await f.materialize(p);
  const result = f.execute(p, "check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "xx");
});
it("a replacement keeps its target's position and restores it on deselection", async (t) => {
  const f = await setup(t);
  await f.add("base", {
    name: "Base",
    scripts: { lint: "printf 'base\\n'", check: "npm run lint" },
  });
  await f.add("a", { name: "A", scripts: { lint: "printf 'extra\\n'" } });
  await f.add("z", {
    name: "Z",
    scripts: { lint: { command: "printf 'replacement\\n'", replaces: "base" } },
  });
  await f.writeScripts({ lint: "printf 'original\\n'", other: "echo untouched" });
  const selected = ["base", "z", "a"];
  const known = await run(
    loadPolicy(f.policy, selected, { repository: "example/fork", commit: "a".repeat(40) }),
  );
  const p = await run(f.plan(selected));
  await f.materialize(p);
  const result = f.execute(p, "check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "original\nreplacement\nextra\n");
  assert.equal(manifest(p).scripts.other, "echo untouched");
  assert.ok((await run(f.plan(selected))).files.every((file) => file.kind === "noop"));
  const restored = await run(
    f.plan(["base", "a"], "npm", {
      previousBundles: known.bundles,
    }),
  );
  await f.materialize(restored);
  const after = f.execute(restored, "check");
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout, "original\nbase\nextra\n");
});
it("replacement targets retain their identity until after command deduplication", async (t) => {
  const f = await setup(t);
  await f.add("base", { name: "Base", scripts: { check: "printf 'shared\\n'" } });
  await f.add("a", { name: "A", scripts: { check: "printf 'shared\\n'" } });
  await f.add("b", {
    name: "B",
    scripts: { check: { command: "printf 'replacement\\n'", replaces: "base" } },
  });
  const p = await run(f.plan(["base", "a", "b"]));
  await f.materialize(p);
  const result = f.execute(p, "check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "replacement\nshared\n");
});
it.effect(
  "missing targets and conflicting replacements fail read-only with source context",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() => f.add("base", { name: "Base", scripts: { check: "printf base" } }));
    yield* Effect.promise(() =>
      f.add("a", {
        name: "A",
        scripts: { check: { command: "printf a", replaces: "missing" } },
      }),
    );
    const before = yield* Effect.promise(() => snapshot(f.project));
    yield* assertFails(f.plan(["base", "a"]), /a\/bundle\.json.*scripts\.check.*missing/s);
    yield* Effect.promise(() =>
      f.add("a", {
        name: "A",
        scripts: { check: { command: "printf a", replaces: "base" } },
      }),
    );
    yield* Effect.promise(() =>
      f.add("b", {
        name: "B",
        scripts: { check: { command: "printf b", replaces: "base" } },
      }),
    );
    for (const integrations of [
      ["a", "b"],
      ["b", "a"],
    ]) {
      yield* assertFails(
        f.plan(["base", ...integrations]),
        /b\/bundle\.json.*scripts\.check.*[Cc]onflict.*a\/bundle\.json/s,
      );
    }
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
it("identical replacements coalesce and can target an integration contribution", async (t) => {
  const f = await setup(t);
  await f.add("base", { name: "Base", scripts: { check: "printf 'base\\n'" } });
  await f.add("a", { name: "A", scripts: { check: "printf 'extra\\n'" } });
  for (const id of ["b", "c"]) {
    await f.add(id, {
      name: id,
      scripts: { check: { command: "printf 'replacement\\n'", replaces: "a" } },
    });
  }
  const p = await run(f.plan(["base", "c", "a", "b"]));
  await f.materialize(p);
  const result = f.execute(p, "check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "base\nreplacement\n");
});
it.effect(
  "an absent scripts section stays absent when there is nothing to manage",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, "package.json"), '{ "name": "fixture" }\n'),
    );
    const p = yield* f.plan();
    assert.equal(json(content(p)).scripts, undefined);
    assert.equal(p.files.find((file) => file.path === "package.json")?.kind, "noop");
  }),
);
it("opaque compound originals and contributions keep POSIX shell semantics", async (t) => {
  const originals = [
    "printf 'one\\n' && printf 'two\\n'",
    "false || printf 'fallback\\n'",
    "false; printf 'last\\n'",
    "printf 'pipe\\n' | tr a-z A-Z",
    "(printf 'subshell\\n')",
    "printf 'comment\\n' # closing group must not be commented out",
    "printf 'multiline\\n'\nprintf 'next\\n'",
    "cat <<'END'\nheredoc\nEND",
    "printf 'continued\\n' \\",
  ];
  const expected = [
    "one\ntwo\n",
    "fallback\n",
    "last\n",
    "PIPE\n",
    "subshell\n",
    "comment\n",
    "multiline\nnext\n",
    "heredoc\n",
    "continued\n",
  ];
  const f = await setup(t);
  for (const [index, original] of originals.entries()) {
    await f.writeScripts({ check: original, untouched: "echo untouched" });
    await f.add("base", { name: "Base", scripts: { check: original } });
    await f.add("end", { name: "End", scripts: { check: "printf 'managed-end\\n'" } });
    const p = await run(f.plan(["base", "end"]));
    await f.materialize(p);
    const result = f.execute(p, "check");
    assert.equal(result.status, 0, `${original}: ${result.stderr}`);
    assert.equal(
      result.stdout,
      `${defined(expected[index])}${defined(expected[index])}managed-end\n`,
    );
    assert.equal(manifest(p).scripts.untouched, "echo untouched");
  }
});
it("failure in an original or contribution prevents later expressions, without flattening ||", async (t) => {
  const f = await setup(t);
  await f.add("base", {
    name: "Base",
    scripts: { check: "false || (printf 'recovered\\n'; exit 7)" },
  });
  await f.add("end", { name: "End", scripts: { check: "printf 'must-not-run\\n'" } });
  const selected = ["base", "end"];
  let p = await run(f.plan(selected));
  await f.materialize(p);
  let result = f.execute(p, "check");
  assert.equal(result.status, 7);
  assert.equal(result.stdout, "recovered\n");
  await f.writeScripts({ check: "printf 'original\\n'; exit 9" });
  p = await run(f.plan(selected));
  await f.materialize(p);
  result = f.execute(p, "check");
  assert.equal(result.status, 9);
  assert.equal(result.stdout, "original\n");
});
it("deselection rebuilds shared scripts, restores original bytes and removes originally absent wrappers", async (t) => {
  const f = await setup(t);
  const original = "printf 'original\\n' # retained exactly\n";
  await f.writeScripts({ check: original, other: "echo other" });
  await f.add("a", {
    name: "A",
    scripts: { check: "printf 'shared\\n'", prepare: "printf 'prepare\\n'" },
  });
  await f.add("b", { name: "B", scripts: { check: "printf 'shared\\n'" } });
  const both = ["base", "a", "b"];
  const known = await run(
    loadPolicy(f.policy, both, { repository: "example/fork", commit: "a".repeat(40) }),
  );
  const p = await run(f.plan(both));
  await f.materialize(p);
  const one = await run(
    f.plan(["base", "b"], "npm", {
      previousBundles: known.bundles,
    }),
  );
  assert.equal(manifest(one).scripts["buttons:check"], manifest(p).scripts["buttons:check"]);
  assert.equal(manifest(one).scripts.prepare, undefined);
  assert.equal(manifest(one).scripts["buttons:prepare"], undefined);
  await f.materialize(one);
  const none = await run(f.plan(empty, "npm", { previousBundles: known.bundles }));
  assert.deepEqual(manifest(none).scripts, { check: original, other: "echo other" });
  assert.equal(none.requiresConfirmation, true);
  await f.materialize(none);
  const result = f.execute(none, "check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "original\n");
});
it.effect(
  "edited helpers are normal replacement conflicts, not inferred command history",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("base", { name: "Base", scripts: { check: "echo prescribed" } }),
    );
    const first = yield* f.plan();
    const scripts = manifest(first).scripts;
    scripts["buttons:check"] = "echo locally edited";
    yield* Effect.promise(() => f.writeScripts(scripts));
    const p = yield* f.plan();
    const helper = defined(p.packageEntries.find((entry) => entry.name === "buttons:check"));
    assert.equal(helper.kind, "replacement");
    assert.equal(helper.conflict, true);
    assert.equal(p.requiresConfirmation, true);
    assert.equal(manifest(p).scripts.check, scripts.check);
    assert.equal(manifest(p).scripts["buttons:check"], manifest(first).scripts["buttons:check"]);
  }),
);
it.effect(
  "edited public references and unowned reserved helpers fail actionably without mutation",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("base", { name: "Base", scripts: { check: "echo managed" } }),
    );
    for (const scripts of [
      { check: "npm run buttons:check && echo edited" },
      { check: "(echo old) && npm run buttons:check" },
      { check: "echo original", "buttons:check": "echo collision" },
      { "buttons:check": "echo collision" },
    ]) {
      yield* Effect.promise(() => f.writeScripts(scripts));
      const before = yield* Effect.promise(() => snapshot(f.project));
      yield* assertFails(
        f.plan(),
        /scripts.check:.*(Restore the generated wrapper|Reserved namespace collision)/,
      );
      assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    }
    yield* Effect.promise(() =>
      f.add("base", { name: "Base", scripts: { "buttons:custom": "echo forbidden" } }),
    );
    yield* assertFails(f.plan(), /reserved buttons: namespace/);
  }),
);
it("all target manager runners execute and exact wrappers migrate safely between managers", async (t) => {
  const f = await setup(t);
  await f.add("base", {
    name: "Base",
    scripts: { check: "printf 'managed\\n'", prepare: "printf 'prepared\\n'" },
  });
  await f.add("override", {
    name: "Override",
    scripts: { check: { command: "printf 'replacement\\n'", replaces: "base" } },
  });
  const selected = ["base", "override"];
  const original = "printf 'original\\n'";
  await f.writeScripts({ check: original });
  for (const manager of ["npm", "pnpm", "yarn", "bun"] as const) {
    const p = await run(f.plan(selected, manager));
    assert.equal(
      defined(manifest(p).scripts.check).split(" && ").at(-1),
      `${manager} run buttons:check`,
    );
    await f.materialize(p);
    assert.equal(f.execute(p, "check").stdout, "original\nreplacement\n");
    const prepared = f.execute(p, "prepare");
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(prepared.stdout, "prepared\n");
    assert.equal(manifest(p).scripts.prepare, `${manager} run buttons:prepare`);
    assert.ok((await run(f.plan(selected, manager))).files.every((file) => file.kind === "noop"));
  }
  assert.equal(
    await fs.readFile(path.join(f.project, "runner.log"), "utf8"),
    "npm run buttons:check\nnpm run buttons:prepare\npnpm run buttons:check\npnpm run buttons:prepare\nyarn run buttons:check\nyarn run buttons:prepare\nbun run buttons:check\nbun run buttons:prepare\n",
  );
});
