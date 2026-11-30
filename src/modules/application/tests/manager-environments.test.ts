import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { encodeJson } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { planProject, type PackageManager } from "../../planning/index.ts";
import { resolveInputs } from "../../policy/index.ts";
import { applyPlan, createDependencyAdapter, resolveTargetManager } from "../index.ts";
for (const manager of ["npm", "pnpm", "yarn", "bun"] as PackageManager[]) {
  it.effect(
    `${manager}: project version, lockfile, linker and lifecycle settings belong to the manager`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(() =>
        fs.writeFile(
          path.join(f.project, "package.json"),
          encodeJson({ name: "app", packageManager: `${manager}@99.0.0` }),
        ),
      );
      const files: Record<string, string | Buffer> = {
        ".npmrc":
          "ignore-scripts=true\nnode-linker=hoisted\nmanage-package-manager-versions=true\n",
        ".yarnrc": "--install.pnp true\n",
        ".pnp.cjs": "throw new Error('must not execute');\n",
        "bunfig.toml": '[install]\nlinker = "hoisted"\n',
        "node_modules/.package-lock.json": "native metadata\n",
        ...{
          npm: { "package-lock.json": '{"lockfileVersion":2}\n' },
          pnpm: { "pnpm-lock.yaml": "unrecognized native format\n" },
          yarn: { "yarn.lock": "unrecognized native format\n" },
          bun: { "bun.lockb": Buffer.from([0, 255, 128, 1]) },
        }[manager],
      };
      for (const [name, bytes] of Object.entries(files)) {
        yield* Effect.promise(() =>
          fs.mkdir(path.dirname(path.join(f.project, name)), { recursive: true }),
        );
        yield* Effect.promise(() => fs.writeFile(path.join(f.project, name), bytes));
      }
      const resolution = yield* resolveTargetManager(f.project);
      if (resolution.kind !== "resolved") {
        throw Error("Expected manager");
      }
      let calls = 0;
      const adapter = createDependencyAdapter(resolution.target, {
        run: (command, args, cwd) => {
          calls++;
          assert.deepEqual([command, args, cwd], [manager, ["install"], f.project]);
          return Effect.succeed({ code: 0, stdout: "", stderr: "" });
        },
      });
      const policy = yield* f.load();
      const resolved = yield* resolveInputs(policy, {});
      const plan = yield* planProject(f.project, resolved, { manager: resolution.target.manager });
      assert.equal(calls, 0);
      assert.equal(
        (yield* applyPlan(plan, { approved: true, dependencies: adapter })).dependencyWork,
        "completed",
      );
      assert.equal(calls, 1);
      for (const [name, bytes] of Object.entries(files)) {
        assert.deepEqual(
          yield* Effect.promise(() => fs.readFile(path.join(f.project, name))),
          Buffer.from(bytes),
        );
      }
    }),
  );
}
