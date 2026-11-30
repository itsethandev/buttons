import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters, promisify } from "node:util";

import type { TestContext } from "vitest";

const exec = promisify(execFile);
let bunPath: Promise<string> | undefined;
const deadline = 20_000;

interface Terminal {
  readonly expect: (text: string) => Promise<void>;
  readonly send: (keys: string) => void;
  readonly finish: (code: number) => Promise<string>;
}

export async function terminal(
  t: Pick<TestContext, "onTestFinished">,
  command: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Terminal> {
  // Resolve the test driver outside the restricted PATH used by packaged CLI fixtures.
  const bun = await (bunPath ??= exec("bun", ["--print", "process.execPath"]).then(({ stdout }) =>
    stdout.trim(),
  ));
  const driver = spawn(
    bun,
    [fileURLToPath(new URL("./pty-driver.ts", import.meta.url)), ...command],
    {
      cwd,
      env: { ...env, CI: undefined, NO_COLOR: undefined, TERM: "xterm-256color", FORCE_COLOR: "0" },
    },
  );
  driver.stdin.on("error", () => {
    // An exiting driver may close its input before a pending write finishes.
  });
  let output = "";
  let cursor = 0;
  const formatted = () => stripVTControlCharacters(output);
  const finished = new Promise<number | null>((resolve, reject) => {
    driver.once("error", reject);
    driver.once("close", resolve);
  });
  t.onTestFinished(async () => {
    driver.stdin.end();
    await finished;
  });

  function expect(text: string) {
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        const index = formatted().indexOf(text, cursor);
        if (index >= 0) {
          cursor = index + text.length;
          cleanup();
          resolve();
        }
      };
      const missing = () => {
        cleanup();
        reject(Error(`Missing ${JSON.stringify(text)}; output:\n${formatted()}`));
      };
      const fail = (error: unknown) => {
        cleanup();
        reject(Error("Terminal driver failed", { cause: error }));
      };
      const timer = setTimeout(missing, deadline);
      const cleanup = () => {
        clearTimeout(timer);
        driver.stdout.off("data", check);
        driver.stderr.off("data", check);
      };
      driver.stdout.on("data", check);
      driver.stderr.on("data", check);
      check();
      void finished.then(missing, fail);
    });
  }
  for (const stream of [driver.stdout, driver.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (data: string) => {
      output += data;
    });
  }
  return {
    expect,
    send: (keys: string) => {
      driver.stdin.write(keys);
    },
    async finish(code: number) {
      assert.equal(await finished, code, formatted());
      return formatted();
    },
  };
}
