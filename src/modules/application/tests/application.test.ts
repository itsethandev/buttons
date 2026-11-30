import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import {
  defined,
  encodeJson,
  json,
  objects,
  manifest as parseManifest,
} from "../../../../tests/shared/assertions.ts";
import { snapshot } from "../../../../tests/shared/fixtures.ts";
import {
  loadPreviousIntent,
  selectionFilename,
  type PolicySelections,
} from "../../policy/index.ts";
import { createNodeApplicationFileSystem, nodeApplicationFileSystem } from "../adapters.ts";
import { applyPlan, OperationError, type ApplicationDependencies } from "../index.ts";
import { noInstall, setup, failure, mtimes } from "./application-fixtures.ts";
const forbiddenMutation = () => Effect.die("Matching application must not mutate filesystem");
const empty: PolicySelections = ["base"];
it.effect(
  "declined and unapproved plans perform zero writes and no external operations",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() => f.put(".oxlintrc.json", "local edits"));
    const plan = yield* f.plan();
    assert.equal(plan.requiresConfirmation, true);
    const notedPlan = {
      ...plan,
      notes: [{ bundle: "example/fork:base", name: "Tools", message: "Follow up." }],
    };
    const before = yield* Effect.promise(() => snapshot(f.project));
    const times = yield* Effect.promise(() => mtimes(f.project));
    const forbidden: ApplicationDependencies = {
      install: () => Effect.die("Must not install"),
    };
    for (const approved of [false, undefined]) {
      const report = yield* applyPlan(notedPlan, {
        ...(approved === undefined ? {} : { approved }),
        dependencies: forbidden,
      });
      assert.equal(report.status, "declined");
      assert.deepEqual(report.completed, []);
      assert.deepEqual(report.notes, []);
    }
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    assert.deepEqual(yield* Effect.promise(() => mtimes(f.project)), times);
  }),
);
it.effect(
  "incomplete and stale plans fail before writes, including stale modes and absent candidates",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    const plan = yield* f.plan();
    const before = yield* Effect.promise(() => snapshot(f.project));
    const incomplete = yield* failure(
      applyPlan(
        {
          ...plan,
          complete: false,
          notes: [{ bundle: "example/fork:base", name: "Tools", message: "Follow up." }],
        },
        { approved: true, dependencies: noInstall },
      ),
    );
    assert.equal(incomplete.phase, "validation");
    assert.deepEqual(incomplete.report.completed, []);
    assert.deepEqual(incomplete.report.notes, []);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    yield* Effect.promise(() => fs.chmod(path.join(f.project, "package.json"), 0o600));
    assert.match(
      (yield* failure(applyPlan(plan, { approved: true, dependencies: noInstall }))).message,
      /Target changed/,
    );
    const fresh = yield* f.plan();
    yield* Effect.promise(() => f.put(".oxfmtrc.json", "new target content"));
    const changed = yield* Effect.promise(() => snapshot(f.project));
    assert.match(
      (yield* failure(applyPlan(fresh, { approved: true, dependencies: noInstall }))).message,
      /Target changed/,
    );
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), changed);
  }),
);
it.effect(
  "applies approved replacements exactly, preserving unrelated dependencies and files",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.put("package.json", {
        name: "app",
        private: true,
        custom: { keep: [1, 2] },
        scripts: { install: "exit 99", check: "echo original" },
        devDependencies: { prettier: "3", unrelated: "4" },
      }),
    );
    yield* Effect.promise(() => f.put(".oxlintrc.json", '{"rules":{"local":"error"}}'));
    yield* Effect.promise(() => fs.chmod(path.join(f.project, ".oxlintrc.json"), 0o600));
    yield* Effect.promise(() => f.put("prettier.config.js", "throw Error('must not execute');"));
    yield* Effect.promise(() => f.put("unlisted.config.js", "keep"));
    yield* Effect.promise(() => f.write("base/files/tools/nested/check.sh", "#!/bin/sh\nexit 0\n"));
    const declarationFile = path.join(f.policy, "base/bundle.json");
    const declaration = json(yield* Effect.promise(() => fs.readFile(declarationFile, "utf8")));
    const files: ReturnType<typeof objects>[number][] = [];
    for (const file of objects(declaration.files)) {
      files.push({ ...file, executable: file.target === "tools/nested/check.sh" });
    }
    yield* Effect.promise(() =>
      fs.writeFile(declarationFile, encodeJson({ ...declaration, files })),
    );
    const plan = yield* f.plan();
    // Policy edits after confirmation cannot change application output.
    yield* Effect.promise(() =>
      f.write("base/files/.oxlintrc.json", { rules: { different: "warn" } }),
    );
    const report = yield* applyPlan(plan, { approved: true, dependencies: noInstall });
    assert.equal(report.status, "completed");
    assert.deepEqual(report.incomplete, []);
    for (const file of plan.files) {
      if (file.after.kind === "absent") {
        yield* Effect.promise(() =>
          assert.rejects(fs.lstat(path.join(f.project, file.path)), { code: "ENOENT" }),
        );
      } else {
        assert.equal(
          (yield* Effect.promise(() => fs.readFile(path.join(f.project, file.path)))).toString(
            "base64",
          ),
          file.after.base64,
        );
        assert.equal(
          (yield* Effect.promise(() => fs.stat(path.join(f.project, file.path)))).mode & 0o777,
          file.after.mode,
        );
      }
    }
    const manifest = parseManifest(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "package.json"), "utf8")),
    );
    assert.deepEqual(manifest.custom, { keep: [1, 2] });
    assert.equal(manifest.scripts.install, "exit 99");
    assert.equal(manifest.devDependencies.unrelated, "4");
    assert.equal(manifest.devDependencies.prettier, "3");
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "prettier.config.js"), "utf8")),
      "throw Error('must not execute');",
    );
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "unlisted.config.js"), "utf8")),
      "keep",
    );
    assert.equal(
      (yield* Effect.promise(() => fs.stat(path.join(f.project, "tools/nested/check.sh")))).mode &
        0o777,
      0o755,
    );
  }),
);
it.effect(
  "matching rerun installs without filesystem mutations or changed mtimes",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* applyPlan(yield* f.plan(), { approved: true, dependencies: noInstall });
    const plan = yield* f.plan();
    assert.ok(plan.files.every((file) => file.kind === "noop"));
    const before = yield* Effect.promise(() => snapshot(f.project));
    const times = yield* Effect.promise(() => mtimes(f.project));
    let installations = 0;
    const report = yield* applyPlan(plan, {
      approved: true,
      dependencies: {
        install: () =>
          Effect.sync(() => {
            installations++;
          }),
      },
      fileSystem: {
        createDirectory: forbiddenMutation,
        writeFile: forbiddenMutation,
        removeFile: forbiddenMutation,
      },
    });
    assert.equal(installations, 1);
    assert.equal(report.dependencyWork, "completed");
    assert.deepEqual(report.completed, [{ kind: "install-dependencies", path: "package.json" }]);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
    assert.deepEqual(yield* Effect.promise(() => mtimes(f.project)), times);
  }),
);
it.effect(
  "deselection removes identifiable contributions, retains unrelated directories and shared requirements",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("extra", {
        name: "Extra",
        scripts: { check: "echo extra" },
        devDependencies: { extra: "1", oxlint: "1.0.0" },
      }),
    );
    yield* Effect.promise(() => f.write("extra/files/extra/config.sh", "managed"));
    const selected = ["base", "extra"];
    const loaded = yield* f.load(selected);
    yield* applyPlan(yield* f.plan(selected), { approved: true, dependencies: noInstall });
    yield* Effect.promise(() => f.put("extra/unrelated.txt", "keep"));
    const previous = yield* loadPreviousIntent(f.project);
    assert.ok(previous !== undefined);
    const plan = yield* f.plan(empty, { previousBundles: loaded.bundles });
    assert.equal(plan.requiresConfirmation, true);
    yield* applyPlan(plan, { approved: true, dependencies: noInstall });
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(f.project, "extra/config.sh")), { code: "ENOENT" }),
    );
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "extra/unrelated.txt"), "utf8")),
      "keep",
    );
    const manifest = parseManifest(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "package.json"), "utf8")),
    );
    assert.equal(manifest.devDependencies.extra, undefined);
    assert.equal(manifest.devDependencies.oxlint, "1.0.0");
    assert.doesNotMatch(defined(manifest.scripts["buttons:check"]), /extra/);
  }),
);
it.effect(
  "failed deselection retains retry identity until all cleanup finishes",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => setup(t));
    yield* Effect.promise(() =>
      f.add("extra", {
        name: "Extra",
        scripts: { check: "echo extra", extra: "echo exclusive" },
        devDependencies: { extra: "1", oxlint: "1.0.0" },
      }),
    );
    yield* Effect.promise(() => f.write("extra/files/extra/config.sh", "managed"));
    yield* Effect.promise(() =>
      f.put("package.json", {
        scripts: { extra: "echo original", unrelated: "echo keep" },
        devDependencies: { unrelated: "2" },
      }),
    );
    const selected = ["base", "extra"];
    yield* applyPlan(yield* f.plan(selected), { approved: true, dependencies: noInstall });
    yield* Effect.promise(() => f.put("extra/unrelated.txt", "keep"));
    yield* Effect.promise(() => f.write("base/files/.oxfmtrc.json", { printWidth: 100 }));
    const replan = Effect.fnUntraced(function* () {
      const previous = yield* loadPreviousIntent(f.project);
      assert.ok(previous !== undefined);
      const { bundles: previousBundles } = yield* f.load(defined(previous.sources[0]).bundles);
      return yield* f.plan(empty, { previousBundles });
    });
    const approved = yield* replan();
    const displayed = structuredClone(approved.files);
    const error = yield* failure(
      applyPlan(approved, {
        approved: true,
        dependencies: noInstall,
        fileSystem: {
          ...nodeApplicationFileSystem,
          removeFile: () => Effect.fail(new OperationError({ detail: "Cleanup denied" })),
        },
      }),
    );
    assert.equal(error.report.failed?.path, "extra/config.sh");
    assert.ok(error.report.completed.some((entry) => entry.path === ".oxfmtrc.json"));
    assert.equal(
      error.report.completed.some((entry) => entry.path === selectionFilename),
      false,
    );
    assert.deepEqual(approved.files, displayed);
    assert.deepEqual((yield* loadPreviousIntent(f.project))?.sources[0]?.bundles, [
      "base",
      "extra",
    ]);
    assert.equal(
      json(yield* Effect.promise(() => fs.readFile(path.join(f.project, ".oxfmtrc.json"), "utf8")))
        .printWidth,
      100,
    );
    yield* applyPlan(yield* replan(), { approved: true, dependencies: noInstall });
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(f.project, "extra/config.sh")), { code: "ENOENT" }),
    );
    assert.equal(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "extra/unrelated.txt"), "utf8")),
      "keep",
    );
    const manifest = parseManifest(
      yield* Effect.promise(() => fs.readFile(path.join(f.project, "package.json"), "utf8")),
    );
    assert.equal(manifest.devDependencies.extra, undefined);
    assert.equal(manifest.devDependencies.oxlint, "1.0.0");
    assert.equal(manifest.devDependencies.unrelated, "2");
    assert.equal(manifest.scripts.extra, "echo original");
    assert.equal(manifest.scripts["buttons:extra"], undefined);
    assert.equal(manifest.scripts.unrelated, "echo keep");
    assert.doesNotMatch(defined(manifest.scripts["buttons:check"]), /extra/);
    assert.deepEqual((yield* loadPreviousIntent(f.project))?.sources[0]?.bundles, ["base"]);
  }),
);
for (const failureAt of ["write", "publication"] as const) {
  it.effect(
    `failed selection ${failureAt} preserves retry identity and leaves no temporary files`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => setup(t));
      yield* Effect.promise(() => f.add("extra", { name: "Extra" }));
      const selected = ["base", "extra"];
      yield* applyPlan(yield* f.plan(selected), { approved: true, dependencies: noInstall });
      const previous = yield* loadPreviousIntent(f.project);
      assert.ok(previous !== undefined);
      const prior = yield* f.load(selected);
      const plan = yield* f.plan(empty, { previousBundles: prior.bundles });
      assert.deepEqual(
        plan.files.filter((file) => file.kind !== "noop").map((file) => file.path),
        [selectionFilename],
      );
      const before = yield* Effect.promise(() => snapshot(f.project));
      const fileSystem = createNodeApplicationFileSystem({
        ...fs,
        open: async (...args) => {
          const handle = await fs.open(...args);
          if (failureAt === "write") {
            const write = handle.writeFile.bind(handle);
            handle.writeFile = async () => {
              await write("partial JSON");
              throw Error("disk full during selection write");
            };
          }
          return handle;
        },
        rename:
          failureAt === "publication"
            ? () => {
                throw Error("selection publication failed");
              }
            : fs.rename,
      });
      const error = yield* failure(
        applyPlan(plan, { approved: true, dependencies: noInstall, fileSystem }),
      );
      assert.equal(error.phase, "filesystem");
      assert.equal(error.report.failed?.path, selectionFilename);
      assert.deepEqual(error.report.incomplete, [{ kind: "write-file", path: selectionFilename }]);
      assert.deepEqual(error.report.completed, [
        { kind: "install-dependencies", path: "package.json" },
      ]);
      assert.deepEqual(
        error.report.observed,
        defined(plan.files.find((file) => file.path === selectionFilename)).before,
      );
      assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before); // No leftover staging file.
      const saved = yield* loadPreviousIntent(f.project);
      assert.deepEqual(saved?.sources[0]?.bundles, ["base", "extra"]);
      const retryPolicy = yield* f.load(saved.sources[0].bundles);
      const retry = yield* f.plan(empty, { previousBundles: retryPolicy.bundles });
      yield* applyPlan(retry, { approved: true, dependencies: noInstall });
      assert.deepEqual((yield* loadPreviousIntent(f.project))?.sources[0]?.bundles, ["base"]);
    }),
  );
}
