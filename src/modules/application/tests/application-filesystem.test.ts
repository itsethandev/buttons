import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { defined, encodeJson, json, objects } from "../../../../tests/shared/assertions.ts";
import { snapshot } from "../../../../tests/shared/fixtures.ts";
import { loadPreviousIntent, selectionFilename } from "../../policy/index.ts";
import { nodeApplicationFileSystem } from "../adapters.ts";
import { applyPlan, ApplicationError, OperationError } from "../index.ts";
import { noInstall, setup, failure } from "./application-fixtures.ts";
it.effect(
  "filesystem failure reports completed files, observed partial bytes/mode, stops and recovers by replanning",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    const plan = yield* f.plan();
    let installed = false;
    const error = yield* failure(
      applyPlan(plan, {
        approved: true,
        dependencies: {
          install: () =>
            Effect.sync(() => {
              installed = true;
            }),
        },
        fileSystem: {
          ...nodeApplicationFileSystem,
          writeFile: (destination, state, create) =>
            destination.endsWith(".oxfmtrc.json")
              ? Effect.tryPromise({
                  try: async () => {
                    await fs.writeFile(destination, "partial", { mode: 0o600 });
                    throw Error("disk full after partial write");
                  },
                  catch: (cause) => new OperationError({ detail: String(cause) }),
                })
              : nodeApplicationFileSystem.writeFile(destination, state, create),
        },
      }),
    );
    assert.ok(Schema.is(ApplicationError)(error));
    assert.equal(error.phase, "filesystem");
    assert.equal(installed, false);
    assert.equal(error.report.dependencyWork, "not-started");
    assert.deepEqual(error.report.completed, []);
    assert.equal(error.report.failed?.path, ".oxfmtrc.json");
    assert.deepEqual(error.report.observed, {
      kind: "file",
      base64: Buffer.from("partial").toString("base64"),
      mode: 0o600,
    });
    assert.ok(error.report.incomplete.some((operation) => operation.path === "package.json"));
    assert.match(defined(error.report.retry), /fresh plan/);
    assert.equal(yield* loadPreviousIntent(f.project), undefined);
    const retry = yield* f.plan();
    yield* applyPlan(retry, { approved: true, dependencies: noInstall });
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, ".oxfmtrc.json"), "utf8")),
      "{}\n",
    );
  }),
);
it.effect(
  "new symlink parents and leafs after planning fail without traversing outside the project",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() => f.write("base/files/nested/config.sh", "managed"));
    const plan = yield* f.plan();
    yield* Effect.promise(() => fs.symlink(f.root, path.join(f.project, "nested")));
    const before = yield* Effect.promise(() => snapshot(f.project));
    const error = yield* failure(applyPlan(plan, { approved: true, dependencies: noInstall }));
    assert.equal(error.phase, "validation");
    assert.deepEqual(error.report.completed, []);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(f.root, "config.sh")), { code: "ENOENT" }),
    );
    yield* Effect.promise(() => fs.unlink(path.join(f.project, "nested")));
    yield* Effect.promise(() =>
      fs.symlink(path.join(f.project, "package.json"), path.join(f.project, ".oxlintrc.json")),
    );
    assert.equal(
      (yield* failure(applyPlan(plan, { approved: true, dependencies: noInstall }))).phase,
      "validation",
    );
  }),
);
it.effect(
  "failed parent creation reports observed directory without deleting it or continuing",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() => f.write("base/files/tools/deep/check.sh", "echo check"));
    const error = yield* failure(
      applyPlan(yield* f.plan(), {
        approved: true,
        dependencies: noInstall,
        fileSystem: {
          ...nodeApplicationFileSystem,
          createDirectory: (destination) =>
            nodeApplicationFileSystem.createDirectory(destination).pipe(
              Effect.andThen(
                Effect.fail(
                  new OperationError({
                    detail: "directory created but downstream filesystem failure",
                  }),
                ),
              ),
            ),
        },
      }),
    );
    assert.deepEqual(error.report.failed, { kind: "create-directory", path: "tools" });
    assert.notEqual(error.report.observed, "unavailable");
    assert.equal(
      typeof error.report.observed === "object" && error.report.observed.kind,
      "directory",
    );
    assert.ok(
      error.report.incomplete.some(
        (entry) => entry.kind === "create-directory" && entry.path === "tools",
      ),
    );
    assert.ok(
      error.report.incomplete.some(
        (entry) => entry.kind === "write-file" && entry.path === "tools/deep/check.sh",
      ),
    );
    assert.equal(
      (yield* Effect.promise(() => fs.stat(path.join(f.project, "tools")))).isDirectory(),
      true,
    );
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(f.project, "tools/deep")), { code: "ENOENT" }),
    );
    yield* applyPlan(yield* f.plan(), { approved: true, dependencies: noInstall });
  }),
);
it.effect(
  "file removal failure stops and reports retained departing contribution",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.write("base/files/prettier.config.js", "throw Error('never execute');"),
    );
    const prior = yield* f.load();
    const declarationFile = path.join(f.policy, "base/bundle.json");
    const declaration = json(yield* Effect.promise(() => fs.readFile(declarationFile, "utf8")));
    const files = objects(declaration.files).filter((file) => file.target !== "prettier.config.js");
    yield* Effect.promise(() =>
      fs.writeFile(declarationFile, encodeJson({ ...declaration, files })),
    );
    yield* Effect.promise(() => f.put("prettier.config.js", "throw Error('never execute');"));
    const error = yield* failure(
      applyPlan(yield* f.plan(undefined, { previousBundles: prior.bundles }), {
        approved: true,
        dependencies: noInstall,
        fileSystem: {
          ...nodeApplicationFileSystem,
          removeFile: () => Effect.fail(new OperationError({ detail: "Removal denied" })),
        },
      }),
    );
    assert.deepEqual(error.report.failed, { kind: "remove-file", path: "prettier.config.js" });
    assert.notEqual(error.report.observed, "unavailable");
    assert.equal(typeof error.report.observed === "object" && error.report.observed.kind, "file");
    assert.deepEqual(error.report.incomplete, [
      { kind: "remove-file", path: "prettier.config.js" },
      { kind: "install-dependencies", path: "package.json" },
      { kind: "write-file", path: selectionFilename },
    ]);
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "prettier.config.js"), "utf8")),
      "throw Error('never execute');",
    );
  }),
);
it.effect(
  "a symlink introduced during application is rechecked before the next file write",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    const outside = path.join(f.root, "outside.json");
    yield* Effect.promise(() => fs.writeFile(outside, "keep"));
    const error = yield* failure(
      applyPlan(yield* f.plan(), {
        approved: true,
        dependencies: noInstall,
        fileSystem: {
          ...nodeApplicationFileSystem,
          writeFile: (destination, state, create) =>
            nodeApplicationFileSystem.writeFile(destination, state, create).pipe(
              Effect.andThen(
                destination.endsWith(".oxfmtrc.json")
                  ? Effect.tryPromise({
                      try: () => fs.symlink(outside, path.join(f.project, ".oxlintrc.json")),
                      catch: (cause) => new OperationError({ detail: String(cause) }),
                    })
                  : Effect.void,
              ),
            ),
        },
      }),
    );
    assert.equal(error.phase, "filesystem");
    assert.deepEqual(error.report.completed, [{ kind: "write-file", path: ".oxfmtrc.json" }]);
    assert.equal(error.report.failed?.path, ".oxlintrc.json");
    assert.equal(error.report.observed, "unavailable");
    assert.equal(yield* Effect.promise(() => fs.readFile(outside, "utf8")), "keep");
  }),
);
it.effect(
  "a failed operation that already wrote intended bytes is not relabeled successful",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    const plan = yield* f.plan();
    const error = yield* failure(
      applyPlan(plan, {
        approved: true,
        dependencies: noInstall,
        fileSystem: {
          ...nodeApplicationFileSystem,
          writeFile: (destination, state, create) =>
            nodeApplicationFileSystem
              .writeFile(destination, state, create)
              .pipe(
                Effect.andThen(
                  Effect.fail(new OperationError({ detail: "failure after file was written" })),
                ),
              ),
        },
      }),
    );
    assert.deepEqual(error.report.completed, []);
    assert.equal(error.report.failed?.path, ".oxfmtrc.json");
    assert.deepEqual(
      error.report.observed,
      defined(plan.files.find((file) => file.path === ".oxfmtrc.json")).after,
    );
    assert.ok(error.report.incomplete.some((entry) => entry.path === ".oxfmtrc.json"));
  }),
);
