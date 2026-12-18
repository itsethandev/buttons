import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import type { TestContext } from "vitest";

import { defined, json, object, objects } from "./assertions.ts";
import { snapshot } from "./fixtures.ts";
import { terminal } from "./terminal.ts";

const exec = promisify(execFile);
const repository = "example/fork";
const workflow = ".github/workflows/quality.yml";
const message = "**MIGRATION NOTE**\n\nRead docs/guide.md and work through its TODO.";
const note = { bundle: `${repository}:base`, name: "Fixture tooling", message };
const ci = { name: "Fixture workflow", description: "Automation" };
type Scope = Pick<TestContext, "onTestFinished">;

async function fixture(t: Scope, command: readonly [string, ...string[]], env: NodeJS.ProcessEnv) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "buttons-cli-"));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const project = path.join(root, "target");
  const put = async (relative: string, value: string | object) => {
    const destination = path.join(root, relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, typeof value === "string" ? value : JSON.stringify(value));
    return destination;
  };
  const git = (...args: string[]) => exec("git", args, { cwd: source, env, timeout: 10_000 });
  const commit = async (summary: string) => {
    await git("add", ".");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--quiet",
      "-m",
      summary,
    );
    return (await git("rev-parse", "HEAD")).stdout.trim();
  };
  await put("source/policy/base/bundle.json", {
    name: note.name,
    description: "Typed inputs",
    note: message,
    inputs: [
      {
        id: "count",
        prompt: "Number of fixtures?",
        type: "number",
        default: 0,
        destination: { file: "config.json", field: ["count"] },
      },
      {
        id: "enabled",
        prompt: "Enable fixture?",
        type: "boolean",
        default: false,
        destination: { file: "config.json", field: ["enabled"] },
      },
      {
        id: "runner",
        type: "choice",
        prompt: "Choose runner",
        options: ["first run", "second run"],
        default: "first run",
      },
      {
        id: "tools",
        type: "multiselect",
        prompt: "Choose tools",
        options: ["one", "two"],
        default: ["one"],
        when: { input: "enabled", equals: false },
      },
      {
        id: "extras",
        type: "multiselect",
        prompt: "Choose extras",
        options: ["extra"],
        default: ["extra"],
        allowEmpty: true,
        when: { input: "tools", contains: "two" },
      },
    ],
    files: [
      { source: "files/config.json", target: "config.json", operation: "compose", format: "json" },
    ],
  });
  await put("source/policy/base/files/config.json", {
    count: 0,
    enabled: false,
    check: "@@base:runner@@ test",
  });
  await put("source/policy/ci/bundle.json", {
    ...ci,
    files: [{ source: "files/workflow.yml", target: workflow, operation: "replace" }],
  });
  await put("source/policy/ci/files/workflow.yml", "name: Fixture\n");
  await put("source/policy/example/bundle.json", {
    name: "Fixture integration",
    description: "Requires shared",
    requires: ["shared"],
  });
  await put("source/policy/shared/bundle.json", {
    name: "Shared implementation",
    description: "Dependency only",
    hidden: true,
  });
  await git("init", "--quiet");
  const initial = await commit("fixture");
  const targetEnv = {
    ...env,
    XDG_CACHE_HOME: path.join(root, "cache"),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${source}.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://github.com/${repository}.git`,
  };
  await put("target/tsconfig.json", "{ deliberately invalid tsconfig }");
  const read = async (file: string) => json(await fs.readFile(path.join(project, file), "utf8"));
  const cli = (...args: string[]) =>
    exec(command[0], [...command.slice(1), ...args], {
      cwd: project,
      env: targetEnv,
      timeout: 30_000,
    });
  const setupConfig = (bundles: string[], answers: object = {}) =>
    put("setup.json", {
      schemaVersion: 2,
      sources: [{ repository, commit: initial, bundles, answers }],
    });
  return {
    initial,
    cli,
    read,
    setupConfig,
    terminal: (...args: string[]) => terminal(t, [...command, ...args], project, targetEnv),
    state: () => snapshot(project),
    planPath: (file: string) => path.join(root, file),
    intent: async () => defined(objects((await read(".buttons.json")).sources)[0]),
    retireWorkflow: async () => {
      await put("source/policy/ci/bundle.json", { ...ci, files: [] });
      return await commit("retire workflow");
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

export const cliScenarios: ReadonlyArray<{
  name: string;
  run: (fixture: Fixture) => Promise<void>;
}> = [
  {
    name: "command groups show help without prompting and malformed commands use native diagnostics",
    async run(f) {
      const before = await f.state();
      const root = await f.cli();
      assert.match(root.stdout, /\bsetup\b/);
      assert.match(root.stdout, /\bsource\b/);
      const source = await f.cli("source");
      assert.match(source.stdout, /\binspect\b/);
      const plan = await f.cli("plan", "--help");
      assert.match(plan.stdout, /--config/);
      assert.match(plan.stdout, /--out/);
      assert.doesNotMatch(plan.stdout, /--wizard/);
      await assert.rejects(f.cli("plan", "--json"), { code: 1, stderr: /--config/ });
      await assert.rejects(f.cli("setup"), { code: 1, stderr: /require a terminal/ });
      assert.deepEqual(await f.state(), before);
    },
  },
  {
    name: "interactive selection validates answers, reruns pinned intent, and can decline removal",
    async run(f) {
      const first = await f.terminal("source", "add", repository);
      await first.expect("Buttons");
      await first.expect(`Choose ${repository}`);
      first.send(" \x1b[B \x1b[B \r");
      await first.expect(`Included dependency ${repository}:shared`);
      await first.expect("Number of fixtures?");
      first.send("\x7fbad\r");
      await first.expect("Enter a finite number.");
      first.send("\x7f\x7f\x7f2\r");
      await first.expect("Enable fixture?");
      first.send("\r");
      await first.expect("Choose runner");
      first.send("\x1b[B\r");
      await first.expect("Choose tools");
      first.send("\x1b[B \r");
      await first.expect("Choose extras");
      first.send(" \r");
      await first.expect("Read-only change plan");
      await first.expect("Apply this plan");
      first.send("y\r");
      completedWithNote(await first.finish(0));
      const intent = await f.intent();
      assert.equal(intent.commit, f.initial);
      assert.deepEqual(intent.bundles, ["base", "ci", "example"]);
      assert.deepEqual(intent.answers, {
        base: { count: 2, enabled: false, runner: "second run", tools: ["one", "two"], extras: [] },
      });

      const rerun = await f.terminal("setup");
      await rerun.expect(`Choose ${repository}`);
      rerun.send("\r");
      await rerun.expect("Number of fixtures?");
      await rerun.expect("2");
      rerun.send("\r");
      await rerun.expect("Enable fixture?");
      rerun.send("\r");
      await rerun.expect("Choose runner");
      rerun.send("\r");
      await rerun.expect("Choose tools");
      rerun.send("\r");
      await rerun.expect("Choose extras");
      rerun.send("\r");
      await rerun.expect("Apply this plan");
      rerun.send("y\r");
      const repeated = await rerun.finish(0);
      assert.match(repeated, /Completed: 0 file changes/);
      completedWithNote(repeated);

      const before = await f.state();
      const remove = await f.terminal("source", "remove", repository);
      await remove.expect(`removal: ${workflow}`);
      await remove.expect("Apply this plan");
      remove.send("\r");
      const declined = await remove.finish(0);
      assert.match(declined, /Plan declined/);
      assert.doesNotMatch(declined, /MIGRATION NOTE/);
      assert.deepEqual(await f.state(), before);
    },
  },
  {
    name: "no implicit source and Ctrl-C before application leave the project unchanged",
    async run(f) {
      const before = await f.state();
      assert.match(await (await f.terminal("setup")).finish(0), /No policy sources configured/);
      const add = await f.terminal("source", "add", repository);
      await add.expect(`Choose ${repository}`);
      add.send("\x03");
      assert.match(await add.finish(130), /Cancelled before application/);
      assert.deepEqual(await f.state(), before);
    },
  },
  {
    name: "interactive update resolves a new commit and removes retired file declarations",
    async run(f) {
      const config = await f.setupConfig(["ci"]);
      const plan = f.planPath("first.plan.json");
      await f.cli("plan", "--config", config, "--out", plan);
      assert.doesNotMatch((await f.cli("apply", plan)).stdout, /MIGRATION NOTE/);
      const updated = await f.retireWorkflow();
      const update = await f.terminal("source", "update");
      await update.expect(`removal: ${workflow}`);
      await update.expect("Apply this plan");
      update.send("y\r");
      await update.finish(0);
      assert.equal((await f.state())[workflow], undefined);
      assert.equal((await f.intent()).commit, updated);
    },
  },
  {
    name: "headless discovery pins Git, planning is read-only, and apply rejects a stale plan",
    async run(f) {
      const inspected = await f.cli("source", "inspect", repository, "--json");
      assert.equal(json(inspected.stdout).commit, f.initial);
      assert.equal(inspected.stderr, "");
      const summary = await f.cli("source", "inspect", repository);
      assert.match(summary.stdout, new RegExp(f.initial));
      assert.match(summary.stdout, /Fixture tooling/);
      assert.match(summary.stdout, /dependency only/);
      assert.match(summary.stdout, /Number of fixtures\?/);
      await assert.rejects(f.cli("source", "inspect", "invalid", "--json"), {
        code: 1,
        stdout: "",
        stderr:
          /^\{"error":\{"code":"BundleError","message":"invalid: invalid \[source\]: Expected GitHub owner\/repo"/,
      });
      const config = await f.setupConfig(["base", "ci", "example"], {
        base: { count: 3, enabled: true, runner: "first run" },
      });
      const plan = f.planPath("setup.plan.json");
      const before = await f.state();
      const planned = await f.cli("plan", "--config", config, "--out", plan, "--json");
      assert.deepEqual(object(json(planned.stdout).plan).notes, [note]);
      assert.deepEqual(await f.state(), before);
      assert.deepEqual(json((await f.cli("apply", plan, "--json")).stdout).notes, [note]);
      assert.deepEqual(await f.read("config.json"), {
        count: 3,
        enabled: true,
        check: "first run test",
      });
      await assert.rejects(f.cli("apply", plan, "--json"), {
        code: 1,
        stderr: /^\{"error":\{"code":[\s\S]*changed/i,
        stdout: "",
      });
      const next = f.planPath("rerun.plan.json");
      const plainPlan = await f.cli("plan", "--config", config, "--out", next);
      assert.match(plainPlan.stdout, /^Read-only change plan$/m);
      assert.doesNotMatch(plainPlan.stdout, /[╭╮╰╯]/);
      const plain = (await f.cli("apply", next)).stdout;
      completedWithNote(plain);
      assert.match(plain, /^Fixture tooling$/m);
    },
  },
];

function completedWithNote(output: string) {
  assert.match(output, /Completed:[\s\S]*MIGRATION NOTE/);
  assert.doesNotMatch(output, /\*\*MIGRATION NOTE\*\*/);
}

export async function runCliScenario(
  scenario: (typeof cliScenarios)[number],
  t: Scope,
  command: readonly [string, ...string[]],
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  await scenario.run(await fixture(t, command, env));
}
