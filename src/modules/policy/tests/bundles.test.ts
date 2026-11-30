import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { it, type TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { assertFails } from "../../../../tests/shared/assertions.ts";
import { fixture, revision, snapshot } from "../../../../tests/shared/fixtures.ts";
import { discoverPolicy, decodeSavedIntent } from "../index.ts";
for (const [label, options] of [
  ["unknown file settings", { arrays: { "/values": "append-unique" } }],
  ["unknown replacement map", { replaces: { "/value": "base" } }],
  ["string field settings", { fields: { "/value": "seed" } }],
  ["unknown field settings", { fields: { "/value": { operation: "seed" } } }],
  ["invalid modes", { defaultMode: "merge" }],
  ["invalid replacement identities", { fields: { "/value": { replaces: "owner/repo:base" } } }],
  ["invalid pointers", { fields: { value: { mode: "seed" } } }],
  ["invalid pointer escapes", { fields: { "/bad~2key": { mode: "seed" } } }],
  ["prototype pointers", { fields: { "/constructor": { mode: "seed" } } }],
  ["missing fields", { fields: { "/missing": { mode: "seed" } } }],
  ["out-of-range array indexes", { fields: { "/values/1": { mode: "seed" } } }],
  ["noncanonical array indexes", { fields: { "/values/00": { mode: "seed" } } }],
  ["negative array indexes", { fields: { "/values/-1": { mode: "seed" } } }],
  [
    "indexes within appended arrays",
    {
      fields: { "/values": { merge: "append-unique" }, "/values/0": { mode: "replace" } },
    },
  ],
  ["non-array merges", { fields: { "/value": { merge: "append-unique" } } }],
  [
    "seeded append arrays",
    { defaultMode: "seed", fields: { "/values": { merge: "append-unique" } } },
  ],
  [
    "inherited seeded append arrays",
    { fields: { "/nested": { mode: "seed" }, "/nested/values": { merge: "append-unique" } } },
  ],
  ["field settings on whole-file operations", { operation: "seed", fields: {} }],
  ["field defaults on whole-file operations", { operation: "replace", defaultMode: "seed" }],
] as const) {
  it.effect(
    `policy loading rejects ${label}`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(() => f.add("invalid", { name: "Invalid" }));
      yield* Effect.promise(() =>
        f.write("invalid/files/config.json", {
          value: true,
          values: [1],
          nested: { values: [1] },
        }),
      );
      yield* Effect.promise(() =>
        f.add("invalid", {
          files: [
            {
              source: "files/config.json",
              target: "config.json",
              operation: "compose",
              format: "json",
              ...options,
            },
          ],
        }),
      );
      yield* Effect.flip(f.load(["invalid"]));
    }),
  );
}
it.effect(
  "policy loading accepts append declarations inside fixed-position arrays",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("valid", { name: "Valid" }));
    yield* Effect.promise(() =>
      f.write("valid/files/config.json", {
        rules: { example: ["error", { allow: ["external"] }] },
      }),
    );
    yield* Effect.promise(() =>
      f.add("valid", {
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: { "/rules/example/1/allow": { merge: "append-unique" } },
          },
        ],
      }),
    );
    yield* f.load(["valid"]);
  }),
);
it.effect(
  "policy loading accepts object-only fields with inherited modes and escaped pointers",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("valid", { name: "Valid" }));
    yield* Effect.promise(() =>
      f.write("valid/files/config.json", {
        rules: { "example/rule~name": "error" },
        nested: { values: [1] },
      }),
    );
    yield* Effect.promise(() =>
      f.add("valid", {
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            defaultMode: "seed",
            fields: {
              "/rules/example~1rule~0name": {},
              "/nested": { mode: "replace" },
              "/nested/values": { merge: "append-unique" },
            },
          },
        ],
      }),
    );
    yield* f.load(["valid"]);
  }),
);
it.effect(
  "flat discovery uses directory identities, descriptions, and no mandatory bundle",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("optional", { name: "Display name", description: "Purpose" }),
    );
    const before = yield* Effect.promise(() => snapshot(f.project));
    const catalog = yield* discoverPolicy(f.policy, revision.repository);
    assert.deepEqual(
      catalog.bundles.map((bundle) => bundle.id),
      ["base", "optional"],
    );
    assert.equal(catalog.bundles[1]?.key, "example/fork:optional");
    assert.deepEqual((yield* f.load([])).bundles, []);
    assert.deepEqual(yield* Effect.promise(() => snapshot(f.project)), before);
  }),
);
it.effect(
  "dependencies are transitive, hidden bundles cannot be selected, explicit intent is distinct",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("shared", { name: "Shared", hidden: true, requires: [] }));
    yield* Effect.promise(() => f.add("middle", { name: "Middle", requires: ["shared"] }));
    yield* Effect.promise(() => f.add("top", { name: "Top", requires: ["middle"] }));
    const loaded = yield* f.load(["top"]);
    assert.deepEqual(
      loaded.bundles.map((bundle) => bundle.id),
      ["shared", "middle", "top"],
    );
    assert.deepEqual(loaded.sources[0]?.bundles, ["top"]);
    yield* assertFails(f.load(["shared"]), /dependency-only/);
    assert.deepEqual(
      (yield* f.load(["middle", "top"])).bundles.map((bundle) => bundle.id),
      ["shared", "middle", "top"],
    );
  }),
);
for (const [requires, expression] of [
  [["missing"], /Missing bundle missing/],
  [["top"], /cycle.*top.*top/i],
  [["owner/repo:other"], /source-local/],
] as const) {
  it.effect(
    `invalid dependency ${requires.join()} fails`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(() => f.add("top", { name: "Top", requires }));
      yield* assertFails(f.load(["top"]), expression);
    }),
  );
}
it.effect(
  "duplicate selections, missing selections and directory aliases fail",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* assertFails(f.load(["base", "base"]), /Duplicate/);
    yield* assertFails(f.load(["gone"]), /Missing bundle/);
    yield* Effect.promise(() => fs.mkdir(path.join(f.policy, "BadName")));
    yield* assertFails(f.load([]), /lowercase/);
  }),
);
it.effect(
  "unselected file content is not loaded and policy code cannot become an installer",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() =>
      f.add("bad", {
        name: "Bad",
        files: [{ source: "files/missing", target: "missing", operation: "replace" }],
      }),
    );
    yield* f.load(["base"]);
    yield* assertFails(f.load(["bad"]), /ENOENT/);
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.policy, "bad/install.ts"), 'throw Error("must not execute")'),
    );
    yield* assertFails(f.load([]), /installers/);
  }),
);
for (const relative of [
  "../escape",
  "/absolute",
  "node_modules/foo",
  ".git/config",
  "C:\\bad",
  ".buttons.json",
  "package.json",
]) {
  it.effect(
    `unsafe or reserved target ${relative}`,
    Effect.fnUntraced(function* (t: TestContext) {
      const f = yield* Effect.promise(() => fixture(t));
      yield* Effect.promise(() =>
        f.add("bad", {
          name: "Bad",
          files: [{ source: "files/x", target: relative, operation: "replace" }],
        }),
      );
      yield* assertFails(f.load(["bad"]), /safe|dedicated/);
    }),
  );
}
it.effect(
  "symlinked bundle/file parents and duplicate JSON keys fail",
  Effect.fnUntraced(function* (t: TestContext) {
    const f = yield* Effect.promise(() => fixture(t));
    yield* Effect.promise(() => f.add("linked", { name: "Linked" }));
    yield* Effect.promise(() =>
      fs.symlink(
        path.join(f.policy, "base/files/.oxlintrc.json"),
        path.join(f.policy, "linked/files"),
      ),
    );
    yield* Effect.promise(() =>
      f.add("linked", { files: [{ source: "files/x", target: "x", operation: "seed" }] }),
    );
    yield* assertFails(f.load(["linked"]), /directory/);
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(f.policy, "linked/bundle.json"),
        '{"name":"A","name":"B","description":"x"}',
      ),
    );
    yield* assertFails(f.load([]), /Duplicate object key/);
  }),
);
it.effect("legacy state is rejected and new sources are canonical and unique", () => {
  const source = { ...revision, bundles: ["base"], answers: {} };
  const valid = JSON.stringify({ schemaVersion: 2, sources: [source] });
  const duplicated = JSON.stringify({ schemaVersion: 2, sources: [source, source] });
  const unpinned = JSON.stringify({
    schemaVersion: 2,
    sources: [{ ...source, commit: "main" }],
  });
  return Effect.gen(function* () {
    yield* Effect.flip(decodeSavedIntent('{"integrations":[],"automation":[]}'));
    const intent = yield* decodeSavedIntent(valid);
    assert.deepEqual(intent.sources, [source]);
    const duplicate = yield* Effect.flip(decodeSavedIntent(duplicated));
    assert.match(duplicate.message, /Duplicate/);
    const mutable = yield* Effect.flip(decodeSavedIntent(unpinned));
    assert.match(mutable.message, /exact policy commit/);
  });
});
