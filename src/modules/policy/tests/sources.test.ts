import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { createSourceStore, repositoryIdentity } from "../index.ts";
const tempDir = Effect.acquireRelease(
  Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "buttons-sources-"))),
  (root) => Effect.promise(() => fs.rm(root, { recursive: true, force: true })),
);

it.effect(
  "sources normalize identity, pin exact commits, cache independently, and work offline",
  () =>
    Effect.gen(function* () {
      let tip = "a".repeat(40);
      let online = true;
      let fetches = 0;
      let resolutions = 0;
      const store = createSourceStore({
        cache: path.join(yield* tempDir, "cache"),
        transport: {
          resolve: () => {
            resolutions++;
            if (!online) {
              throw Error("offline");
            }
            return Promise.resolve(tip);
          },
          materialize: async (_repository, commit, destination) => {
            if (!online) {
              throw Error("offline");
            }
            fetches++;
            await fs.mkdir(path.join(destination, "policy"));
            await fs.writeFile(path.join(destination, "policy/README.md"), commit);
          },
        },
      });
      const first = yield* store.resolve("Alice/Quality");
      assert.equal(first.repository, "alice/quality");
      tip = "b".repeat(40);
      assert.equal((yield* store.resolve("alice/quality", first.commit)).commit, first.commit);
      assert.equal(resolutions, 1);
      assert.equal(fetches, 1);
      const updated = yield* store.resolve("alice/quality");
      assert.notEqual(updated.root, first.root);
      online = false;
      assert.equal((yield* store.resolve("ALICE/QUALITY", first.commit)).root, first.root);
      const error = yield* Effect.flip(store.resolve("alice/quality", "c".repeat(40)));
      assert.match(error.message, /offline/);
    }),
);
it.effect("failed materialization is retried, not marked ready", () =>
  Effect.gen(function* () {
    let count = 0;
    const store = createSourceStore({
      cache: path.join(yield* tempDir, "cache"),
      transport: {
        resolve: () => Promise.resolve("a".repeat(40)),
        materialize: async (_repo, _commit, destination) => {
          count++;
          if (count === 1) {
            throw Error("fetch failed");
          }
          await fs.mkdir(path.join(destination, "policy"));
        },
      },
    });
    const error = yield* Effect.flip(store.resolve("a/b"));
    assert.match(error.message, /fetch failed/);
    yield* store.resolve("a/b");
    assert.equal(count, 2);
  }),
);
for (const reference of ["https://github.com/a/b", "../escape", "a/..", "a/b#main", "a/b/c"]) {
  it(`reject unsupported source ${reference}`, () =>
    assert.throws(() => repositoryIdentity(reference)));
}
