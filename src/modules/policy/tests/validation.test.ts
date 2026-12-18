import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { fixture } from "../../../../tests/shared/fixtures.ts";
import { validatePolicy } from "../index.ts";

it.effect("validate checks guide sources, titles and conditions even on hidden bundles", (t) =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("extra", {
        name: "Extra",
        hidden: true,
        guides: [
          { source: "guides/../bundle.json" },
          { source: "guides/example.md", when: { selected: "missing" } },
          { source: "guides/example.md" },
        ],
      });
      await f.write("extra/guides/example.md", "No heading");
    });
    const issues = (yield* validatePolicy(f.policy)).map((issue) => issue.message).join("\n");
    assert.match(issues, /safe target-relative/);
    assert.match(issues, /static # Title/);
    assert.match(issues, /Unknown source-local bundle/);
    assert.match(issues, /Duplicate/);
  }),
);

it.effect(
  "local validation reports independent failures without blaming blocked checks",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.write("malformed/bundle.json", "{");
      await f.add("cycle-a", { name: "Cycle A", hidden: true, requires: ["cycle-b"] });
      await f.add("cycle-b", { name: "Cycle B", hidden: true, requires: ["cycle-a"] });
      await f.add("unselected", {
        name: "Unselected",
        hidden: true,
        requires: ["malformed", "not-present"],
        files: [
          { source: "../outside", target: "outside", operation: "seed" },
          {
            source: "files/missing.json",
            target: "missing.json",
            operation: "seed",
            format: "json",
          },
          { source: "files/broken.json", target: "broken.json", operation: "seed", format: "json" },
        ],
        inputs: [
          {
            id: "blocked",
            prompt: "Blocked?",
            type: "string",
            destination: { file: "missing.json", field: ["value"] },
          },
          {
            id: "undeclared",
            prompt: "Undeclared?",
            type: "string",
            destination: { file: "undeclared.json", field: ["value"] },
          },
        ],
      });
      await fs.mkdir(path.join(f.policy, "unselected", "files"));
      await fs.writeFile(path.join(f.policy, "unselected", "files", "broken.json"), "{");
      await fs.mkdir(path.join(f.policy, "InvalidName"));
    });
    const issues = yield* validatePolicy(f.policy);
    const messages = issues.map((issue) => issue.message).join("\n");
    assert.match(messages, /InvalidName.*lowercase/);
    assert.match(messages, /malformed\/bundle\.json/);
    assert.match(messages, /cycle-a -> cycle-b -> cycle-a/);
    assert.match(messages, /Missing bundle not-present/);
    assert.match(messages, /safe target-relative POSIX path, got "\.\.\/outside"/);
    assert.match(messages, /files\/missing\.json/);
    assert.match(messages, /files\/broken\.json/);
    assert.match(messages, /inputs\.undeclared\.destination/);
    assert.doesNotMatch(messages, /Missing bundle malformed|inputs\.blocked|No bundles/);
  }),
);

it.effect(
  "validation checks native composition and typed inputs but does not compose bundles together",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(async () => {
      await f.add("one");
      await f.add("two");
      await f.write("one/files/config.json", { value: 1 });
      await f.write("two/files/config.json", { value: 2 });
    });
    assert.deepEqual(yield* validatePolicy(f.policy), []);

    yield* Effect.promise(() =>
      f.add("two", {
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: { "/missing": {} },
          },
        ],
        inputs: [
          {
            id: "missing",
            prompt: "Value?",
            type: "number",
            destination: { file: "config.json", field: ["missing"] },
          },
        ],
      }),
    );
    yield* Effect.flip(f.load(["two"]));
    const issues = yield* validatePolicy(f.policy);
    assert.ok(issues.some((issue) => issue.field === "/missing"));
    assert.ok(issues.some((issue) => issue.field === "inputs.missing.destination"));
  }),
);
