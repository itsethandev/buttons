import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture } from "../../../../tests/shared/fixtures.ts";
import { resolveInputs } from "../../policy/index.ts";
import { planProject } from "../index.ts";
for (const operation of ["seed", "replace"] as const) {
  it.effect(
    `${operation} applies to documentation, hooks, and workflows without filename inference`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      const targets = [
        "docs/module-index.md",
        ".husky/pre-commit",
        ".github/workflows/quality.yml",
      ];
      yield* Effect.promise(() =>
        f.add("automation", {
          name: "Automation",
          requires: [],
          files: targets.map((target, index) => ({
            source: `files/${index}`,
            target,
            operation,
            executable: target.startsWith(".husky/"),
          })),
        }),
      );
      yield* Effect.promise(() => fs.mkdir(path.join(f.policy, "automation/files")));
      for (const [index, target] of targets.entries()) {
        yield* Effect.promise(() =>
          fs.writeFile(path.join(f.policy, `automation/files/${index}`), `contribution ${index}\n`),
        );
        yield* Effect.promise(() =>
          fs.mkdir(path.dirname(path.join(f.project, target)), { recursive: true }),
        );
        yield* Effect.promise(() =>
          fs.writeFile(path.join(f.project, target), "project content\n"),
        );
      }
      const resolved = yield* resolveInputs(yield* f.load(["automation"]), {});
      const plan = yield* planProject(f.project, resolved, { manager: "npm" });
      for (const target of targets) {
        assert.equal(
          plan.files.find((file) => file.path === target)?.kind,
          operation === "seed" ? "noop" : "replacement",
        );
      }
    }),
  );
}
it.effect(
  "overlapping seed destinations fail even when the target already exists",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    for (const id of ["one", "two"]) {
      yield* Effect.promise(() =>
        f.add(id, {
          name: id,
          requires: [],
          files: [{ source: "files/doc", target: "doc.md", operation: "seed" }],
        }),
      );
      yield* Effect.promise(() => fs.mkdir(path.join(f.policy, id, "files")));
      yield* Effect.promise(() => fs.writeFile(path.join(f.policy, id, "files/doc"), id));
    }
    yield* Effect.promise(() => fs.writeFile(path.join(f.project, "doc.md"), "existing"));
    yield* assertFails(
      planProject(f.project, yield* resolveInputs(yield* f.load(["one", "two"]), {}), {
        manager: "npm",
      }),
      /Different complete-file/,
    );
  }),
);
