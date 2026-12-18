import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { fixture, snapshot } from "./shared/fixtures.ts";

const bin = fileURLToPath(new URL("../bin/buttons.js", import.meta.url));

function validate(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [bin, "validate", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: "", XDG_CACHE_HOME: path.join(cwd, "cache") },
    timeout: 5_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test("validate checks the working directory or a relative repository root without changing it", async (t) => {
  const f = await fixture(t);
  await f.add("base", { hidden: true });
  await f.write("base/files/package.json", { scripts: { install: "touch executed; exit 99" } });
  const before = await snapshot(f.root);

  assert.equal(validate(f.root).status, 0);
  assert.equal(validate(f.project, "..").status, 0);
  assert.deepEqual(await snapshot(f.root), before);
  assert.deepEqual((await fs.readdir(f.root)).toSorted(), ["policy", "project"]);
  assert.deepEqual(await fs.readdir(f.project), ["package.json"]);

  await fs.writeFile(path.join(f.policy, "base", "bundle.json"), "{");
  const edited = validate(f.project, "..");
  assert.notEqual(edited.status, 0);
  assert.equal(edited.stdout, "");
  assert.ok(edited.stderr.includes(path.join(f.policy, "base", "bundle.json")));
});

test("validate fails when policy/ is missing or contains no bundles", async (t) => {
  const f = await fixture(t);
  const missing = validate(f.project);
  assert.notEqual(missing.status, 0);
  assert.ok(missing.stderr.includes(path.join(f.project, "policy")));

  const empty = path.join(f.project, "policy");
  await fs.mkdir(empty);
  await fs.writeFile(path.join(empty, "README.md"), "# Policy");
  const result = validate(f.project);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /No bundles/);
});
