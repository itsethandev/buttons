import assert from "node:assert/strict";
import * as fs from "node:fs/promises";

import { it } from "@effect/vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { Effect } from "effect";

import { decodeSavedIntent } from "../src/modules/policy/index.ts";
import { encodeJson, json } from "./shared/assertions.ts";

const readSchema = (file: string) => Effect.promise(() => fs.readFile(`schemas/${file}`, "utf8"));
const intent = {
  schemaVersion: 2,
  sources: [
    { repository: "example/policy", commit: "a".repeat(40), bundles: ["checks"], answers: {} },
  ],
};
const encodedIntent = JSON.stringify(intent);

it.effect(
  "published schemas describe source-pinned state, headless selection, and uniform bundles",
  () =>
    Effect.gen(function* () {
      const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
      const stateSchema = json(yield* readSchema("buttons.schema.json"));
      ajv.addSchema(stateSchema, "buttons.schema.json");
      const state = ajv.getSchema("buttons.schema.json");
      assert.ok(state !== undefined);
      assert.equal(state(intent), true, ajv.errorsText(state.errors));
      yield* decodeSavedIntent(encodedIntent);
      const unfinished = {
        ...intent,
        pending: [
          { sources: intent.sources, managed: { "config.json": { "/ignore": { items: [0] } } } },
        ],
      };
      assert.equal(state(unfinished), true, ajv.errorsText(state.errors));
      yield* decodeSavedIntent(encodeJson(unfinished));
      assert.equal(state({ integrations: [], automation: [] }), false);
      assert.equal(
        state({ ...intent, sources: [{ ...intent.sources[0], commit: "main" }] }),
        false,
      );
      const setup = ajv.compile(json(yield* readSchema("setup.schema.json")));
      assert.equal(setup(intent), true, ajv.errorsText(setup.errors));
      assert.equal(setup({ ...intent, packageManager: "npm" }), false);
      const bundle = ajv.compile(json(yield* readSchema("bundle.schema.json")));
      const declaration = {
        name: "Checks",
        description: "Example policy",
        requires: ["shared"],
        guides: [{ source: "guides/imports.md", when: { selected: "shared" } }],
        files: [
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: { "/ignores": { merge: "append-unique" } },
          },
        ],
      };
      assert.equal(bundle(declaration), true, ajv.errorsText(bundle.errors));
      assert.equal(
        bundle({ ...declaration, guides: [{ source: "guides/imports.md", target: "README.md" }] }),
        false,
      );
      for (const options of [
        { arrays: { "/ignores": "append-unique" } },
        { replaces: { "/ignores": "base" } },
        { fields: { "/ignores": "replace" } },
        { fields: { "/ignores": { operation: "replace" } } },
        { defaultMode: "compose" },
      ]) {
        assert.equal(
          bundle({ ...declaration, files: [{ ...declaration.files[0], ...options }] }),
          false,
        );
      }
      assert.equal(
        bundle({
          ...declaration,
          files: [{ source: "files/doc", target: "doc", operation: "merge" }],
        }),
        false,
      );
    }),
);
