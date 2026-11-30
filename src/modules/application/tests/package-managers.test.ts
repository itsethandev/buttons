import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { defined, manifest as parseManifest } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { planProject, type PackageManager } from "../../planning/index.ts";
import { resolveInputs } from "../../policy/index.ts";
import {
  applyPlan,
  ApplicationError,
  OperationError,
  resolveTargetManager,
  createDependencyAdapter,
} from "../index.ts";
const managers: PackageManager[] = ["npm", "pnpm", "yarn", "bun"];
const put = async (root: string, file: string, value: string | object) => {
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(
    path.join(root, file),
    typeof value === "string" ? value : JSON.stringify(value),
  );
};
it.effect(
  "manager evidence asks on absent, malformed, conflicting declarations/locks; explicit answer feeds script planning",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    assert.equal((yield* resolveTargetManager(f.project)).kind, "question");
    for (const manager of managers) {
      yield* Effect.promise(() =>
        put(f.project, "package.json", { packageManager: `${manager}@99.0.0` }),
      );
      const resolved = yield* resolveTargetManager(f.project);
      assert.equal(resolved.kind === "resolved" && resolved.target.manager, manager);
    }
    for (const [lock, manager] of [
      ["package-lock.json", "npm"],
      ["npm-shrinkwrap.json", "npm"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
    ] as const) {
      yield* Effect.promise(() => put(f.project, "package.json", {}));
      yield* Effect.promise(() => put(f.project, lock, "lock evidence only; never parsed"));
      const resolved = yield* resolveTargetManager(f.project);
      assert.equal(resolved.kind === "resolved" && resolved.target.manager, manager);
      yield* Effect.promise(() => fs.unlink(path.join(f.project, lock)));
    }
    yield* Effect.promise(() => put(f.project, "package.json", { packageManager: "npm@99.0.0" }));
    yield* Effect.promise(() => put(f.project, "yarn.lock", ""));
    let resolution = yield* resolveTargetManager(f.project);
    assert.equal(resolution.kind, "question");
    if (resolution.kind === "question") {
      assert.deepEqual(resolution.evidence, ["packageManager: npm@99.0.0", "yarn.lock"]);
    }
    resolution = yield* resolveTargetManager(f.project, "pnpm");
    if (resolution.kind !== "resolved") {
      throw Error("Expected explicit answer");
    }
    const policy = yield* f.load();
    const resolved = yield* resolveInputs(policy, {});
    const plan = yield* planProject(f.project, resolved, { manager: resolution.target.manager });
    const state = defined(plan.files.find((file) => file.path === "package.json")).after;
    if (state.kind !== "file") {
      throw Error("Expected manifest");
    }
    assert.equal(
      parseManifest(Buffer.from(state.base64, "base64").toString()).scripts.check,
      "pnpm run buttons:check",
    );
    yield* Effect.promise(() => put(f.project, "package.json", { packageManager: "unknown@1" }));
    assert.equal((yield* resolveTargetManager(f.project)).kind, "question");
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "yarn.lock"), "utf8")),
      "",
      "other lockfiles are preserved",
    );
  }),
);
for (const manager of managers) {
  it.effect(
    `${manager}: normal install preserves approved intent, reruns, reports failures and retries without repairing native state`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(() =>
        put(f.project, "package.json", {
          name: "app",
          packageManager: `${manager}@99.0.0`,
          scripts: { install: "exit 99", custom: "echo keep" },
          devDependencies: { unrelated: "1.0.0" },
          custom: true,
        }),
      );
      yield* Effect.promise(() =>
        f.add("base", { name: "Base", devDependencies: { managed: "1.0.0" } }),
      );
      const resolution = yield* resolveTargetManager(f.project);
      if (resolution.kind !== "resolved") {
        throw Error("Expected manager");
      }
      const plan = Effect.fnUntraced(function* () {
        const policy = yield* f.load();
        const resolved = yield* resolveInputs(policy, {});
        return yield* planProject(f.project, resolved, { manager: resolution.target.manager });
      });
      const calls: unknown[] = [];
      let failure: "exit" | "spawn" | "mutate" | undefined;
      const adapter = createDependencyAdapter(resolution.target, {
        run: (cmd, args, cwd) => {
          calls.push([cmd, args, cwd]);
          if (failure === "spawn") {
            return Effect.fail(new OperationError({ detail: "executable not found" }));
          }
          return Effect.promise(async () => {
            if (failure === "mutate") {
              await put(f.project, "package.json", { changed: true });
            }
            return {
              code: failure === "exit" ? 42 : 0,
              stdout: "installer output",
              stderr: failure === "exit" ? "lifecycle failed" : "",
            };
          });
        },
      });
      const initial = yield* plan();
      assert.equal(calls.length, 0, "preview never invokes a manager");
      assert.equal(
        (yield* applyPlan(initial, { approved: false, dependencies: adapter })).status,
        "declined",
      );
      assert.equal(calls.length, 0);
      assert.equal(
        (yield* applyPlan(initial, { approved: true, dependencies: adapter })).dependencyWork,
        "completed",
      );
      assert.deepEqual(calls, [[manager, ["install"], f.project]]);
      const approved = yield* Effect.promise(() =>
        fs.readFile(path.join(f.project, "package.json"), "utf8"),
      );
      const manifest = parseManifest(approved);
      assert.equal(manifest.custom, true);
      assert.equal(manifest.scripts.install, "exit 99");
      assert.equal(manifest.devDependencies.unrelated, "1.0.0");
      assert.equal(manifest.devDependencies.managed, "1.0.0");
      // Success is the manager's exit status, not a fabricated inventory or lockfile audit.
      yield* Effect.promise(() =>
        assert.rejects(fs.stat(path.join(f.project, "node_modules")), { code: "ENOENT" }),
      );
      const matching = yield* plan();
      assert.ok(matching.files.every((file) => file.kind === "noop"));
      yield* applyPlan(matching, { approved: true, dependencies: adapter });
      assert.equal(calls.length, 2);
      yield* Effect.promise(() =>
        put(f.project, "node_modules/.package-lock.json", "native metadata"),
      );
      yield* Effect.promise(() =>
        put(f.project, "node_modules/.bun/managed/package.json", "store target"),
      );
      yield* Effect.promise(() =>
        fs.symlink(".bun/managed", path.join(f.project, "node_modules/managed")),
      );
      for (const mode of ["exit", "spawn"] as const) {
        failure = mode;
        const failed = yield* applyPlan(yield* plan(), {
          approved: true,
          dependencies: adapter,
        }).pipe(
          Effect.match({
            onFailure: (e) => e,
            onSuccess: () => {
              throw Error("Expected failure");
            },
          }),
        );
        assert.ok(Schema.is(ApplicationError)(failed));
        assert.equal(failed.phase, "dependencies");
        assert.equal(failed.report.failed?.kind, "install-dependencies");
        assert.match(
          failed.message,
          mode === "exit" ? /42: lifecycle failed\ninstaller output/ : /executable not found/,
        );
        assert.ok(failed.message.includes(`rerun ${manager} install`));
        assert.equal(
          yield* Effect.promise(() => fs.readFile(path.join(f.project, "package.json"), "utf8")),
          approved,
        );
        assert.ok(
          (yield* Effect.promise(() => fs.readFile(path.join(f.project, ".buttons.json"), "utf8")))
            .length > 0,
        );
        assert.equal(
          yield* Effect.promise(() =>
            fs.readFile(path.join(f.project, "node_modules/.package-lock.json"), "utf8"),
          ),
          "native metadata",
        );
        assert.equal(
          yield* Effect.promise(() => fs.readlink(path.join(f.project, "node_modules/managed"))),
          ".bun/managed",
        );
        assert.equal(
          yield* Effect.promise(() =>
            fs.readFile(path.join(f.project, "node_modules/managed/package.json"), "utf8"),
          ),
          "store target",
        );
        failure = undefined;
        assert.equal(
          (yield* applyPlan(yield* plan(), { approved: true, dependencies: adapter }))
            .dependencyWork,
          "completed",
        );
      }
      const stale = yield* plan();
      yield* Effect.promise(() => put(f.project, "package.json", { stale: true }));
      const count = calls.length;
      const error = yield* adapter
        .install(stale)
        .pipe(Effect.match({ onFailure: (e) => e.message, onSuccess: () => "unexpected" }));
      assert.match(error, /differs from the exact approved/);
      assert.equal(calls.length, count);
      yield* Effect.promise(() => fs.writeFile(path.join(f.project, "package.json"), approved));
      failure = "mutate";
      assert.match(
        yield* adapter
          .install(yield* plan())
          .pipe(Effect.match({ onFailure: (e) => e.message, onSuccess: () => "unexpected" })),
        /no longer matches approved bytes/,
      );
      const foreign = {
        ...stale,
        snapshot: { ...stale.snapshot, root: path.join(f.project, "other") },
      };
      assert.match(
        yield* adapter
          .install(foreign)
          .pipe(Effect.match({ onFailure: (e) => e.message, onSuccess: () => "unexpected" })),
        /another package root/,
      );
    }),
  );
}
