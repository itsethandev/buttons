import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { applyPlan } from "../src/modules/application/index.ts";
import { planProject } from "../src/modules/planning/index.ts";
import { discoverPolicy, loadPolicy, resolveInputs } from "../src/modules/policy/index.ts";
import {
  defined,
  encodeJson,
  json,
  object,
  objects,
  manifest as parseManifest,
} from "./shared/assertions.ts";
import { revision } from "./shared/fixtures.ts";
const reference = path.resolve("tests/fixtures/policies/reference");
const all = ["base", "tailwind", "husky", "github-actions"];
const answers = {
  "example/fork:tailwind": {
    "formatter-stylesheet": "src/theme.css",
    "linter-stylesheet": "src/theme.css",
  },
};
const dependencies = {
  install: () => Effect.void,
};
it.effect(
  "fixed reference policy composes, applies, reruns, and cleans up without changing unrelated application data",
  Effect.fnUntraced(function* ({ onTestFinished }: TestContext) {
    const root = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "its-policy-")));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(root, "package.json"),
        encodeJson({ name: "fixture", scripts: { check: "echo original" }, custom: true }),
      ),
    );
    yield* Effect.promise(() =>
      fs.mkdir(path.join(root, ".github/workflows"), { recursive: true }),
    );
    yield* Effect.promise(() =>
      fs.writeFile(path.join(root, ".github/workflows/app.yml"), "name: untouched\n"),
    );
    const loaded = yield* loadPolicy(reference, all, revision);
    const resolved = yield* resolveInputs(loaded, answers);
    const initial = yield* planProject(root, resolved, { manager: "npm" });
    yield* applyPlan(initial, { approved: true, dependencies });
    const pkg = parseManifest(
      yield* Effect.promise(() => fs.readFile(path.join(root, "package.json"), "utf8")),
    );
    assert.equal(pkg.custom, true);
    assert.match(defined(pkg.scripts.check), /echo original/);
    assert.equal(pkg.devDependencies.oxlint, "1.90.0");
    assert.equal(pkg.devDependencies["eslint-plugin-tailwindcss"], "4.4.0");
    const lint = json(
      yield* Effect.promise(() => fs.readFile(path.join(root, ".oxlintrc.json"), "utf8")),
    );
    assert.equal(object(lint.rules)["no-debugger"], "error");
    assert.equal(object(object(lint.settings).tailwindcss).cssConfigPath, "src/theme.css");
    const rerun = yield* planProject(root, resolved, {
      manager: "npm",
      previousBundles: resolved.policy.bundles,
    });
    assert.ok(rerun.files.every((file) => file.kind === "noop"));
    const base = yield* resolveInputs(yield* loadPolicy(reference, ["base"], revision), {});
    yield* applyPlan(
      yield* planProject(root, base, { manager: "npm", previousBundles: resolved.policy.bundles }),
      { approved: true, dependencies },
    );
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(root, ".github/workflows/buttons.yml")), {
        code: "ENOENT",
      }),
    );
    yield* Effect.promise(() =>
      assert.rejects(fs.stat(path.join(root, ".husky/pre-commit")), { code: "ENOENT" }),
    );
    assert.equal(
      yield* Effect.promise(() =>
        fs.readFile(path.join(root, ".github/workflows/app.yml"), "utf8"),
      ),
      "name: untouched\n",
    );
    const after = parseManifest(
      yield* Effect.promise(() => fs.readFile(path.join(root, "package.json"), "utf8")),
    );
    assert.equal(after.devDependencies["eslint-plugin-tailwindcss"], undefined);
    assert.ok(after.devDependencies.oxfmt !== undefined);
    assert.equal(after.scripts.postinstall, undefined);
  }),
);
it.effect(
  "policy authors can add a bundle and edit native declarations without CLI changes",
  Effect.fnUntraced(function* ({ onTestFinished }: TestContext) {
    const root = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "its-author-")));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    const policy = path.join(root, "policy");
    yield* Effect.promise(() => fs.cp(reference, policy, { recursive: true }));
    yield* Effect.promise(() => fs.mkdir(path.join(policy, "strict/files"), { recursive: true }));
    const arrays = defined(
      objects(
        json(
          yield* Effect.promise(() => fs.readFile(path.join(policy, "base/bundle.json"), "utf8")),
        ).files,
      ).find((file) => file.target === ".oxlintrc.json"),
    ).arrays;
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(policy, "strict/bundle.json"),
        encodeJson({
          name: "Strict",
          description: "Additional rules",
          requires: ["base"],
          scripts: { check: "echo strict" },
          files: [
            {
              source: "files/rules.json",
              target: ".oxlintrc.json",
              operation: "compose",
              format: "json",
              arrays,
            },
          ],
        }),
      ),
    );
    yield* Effect.promise(() =>
      fs.writeFile(path.join(policy, "strict/files/rules.json"), '{"rules":{"eqeqeq":"error"}}'),
    );
    assert.ok(
      (yield* discoverPolicy(policy, revision.repository)).bundles.some(
        (bundle) => bundle.id === "strict",
      ),
    );
    const target = path.join(root, "target");
    yield* Effect.promise(() => fs.mkdir(target));
    yield* Effect.promise(() => fs.writeFile(path.join(target, "package.json"), "{}"));
    const resolved = yield* resolveInputs(yield* loadPolicy(policy, ["strict"], revision), {});
    yield* applyPlan(yield* planProject(target, resolved, { manager: "npm" }), {
      approved: true,
      dependencies,
    });
    assert.equal(
      object(
        json(yield* Effect.promise(() => fs.readFile(path.join(target, ".oxlintrc.json"), "utf8")))
          .rules,
      ).eqeqeq,
      "error",
    );
    assert.match(
      defined(
        parseManifest(
          yield* Effect.promise(() => fs.readFile(path.join(target, "package.json"), "utf8")),
        ).scripts["buttons:check"],
      ),
      /echo strict/,
    );
  }),
);
