import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Fake package runners: execute the generated shell, never install dependencies. */
export async function createScriptRunner(
  root: string,
  project: string,
): Promise<(script: string) => SpawnSyncReturns<string>> {
  const bin = path.join(root, "fake-managers");
  await fs.mkdir(bin);
  for (const manager of ["npm", "pnpm", "yarn", "bun"]) {
    await fs.writeFile(
      path.join(bin, manager),
      `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
if (process.argv[2] !== 'run' || process.argv.length !== 4) process.exit(88);
fs.appendFileSync('runner.log', require('node:path').basename(process.argv[1]) + ' run ' + process.argv[3] + '\\n');
const command = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts[process.argv[3]];
if (typeof command !== 'string') process.exit(89);
const result = spawnSync('/bin/sh', ['-c', command], { stdio: 'inherit' });
process.exit(result.status ?? 90);
`,
      { mode: 0o755 },
    );
  }
  return (script) =>
    spawnSync("/bin/sh", ["-c", script], {
      cwd: project,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
      timeout: 5000,
    });
}
