import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect } from "effect";

import { encodeJson, json } from "../../../../tests/shared/assertions.ts";
import type { fixture } from "../../../../tests/shared/fixtures.ts";
import {
  loadPreviousIntent,
  resolveInputs,
  type BundleError,
  type LoadedBundle,
} from "../../policy/index.ts";
import { planProject, type PlanError } from "../index.ts";

type Fixture = Awaited<ReturnType<typeof fixture>>;

export function contribute(
  f: Fixture,
  id: string,
  value: object,
  options: object = {},
): Effect.Effect<void> {
  return Effect.promise(async () => {
    await f.add(id, { name: id, requires: [] });
    await f.write(`${id}/files/config.json`, value);
    await f.add(id, {
      requires: [],
      files: [
        {
          source: "files/config.json",
          target: "config.json",
          operation: "compose",
          format: "json",
          ...options,
        },
      ],
    });
  });
}

export function output(
  f: Fixture,
  selected: readonly string[],
  previousBundles: readonly LoadedBundle[] = [],
): Effect.Effect<ReturnType<typeof json>, BundleError | PlanError> {
  return Effect.gen(function* () {
    const resolved = yield* resolveInputs(yield* f.load(selected), {});
    const plan = yield* planProject(f.project, resolved, {
      managed: (yield* loadPreviousIntent(f.project))?.managed,
      previousBundles,
    });
    const intent = plan.files.find((file) => file.path === ".buttons.json")?.after;
    assert.ok(intent?.kind === "file");
    yield* Effect.promise(() =>
      fs.writeFile(path.join(f.project, ".buttons.json"), Buffer.from(intent.base64, "base64")),
    );
    const after = plan.files.find((file) => file.path === "config.json")?.after;
    assert.ok(after?.kind === "file");
    return json(Buffer.from(after.base64, "base64").toString());
  });
}

export function writeTarget(f: Fixture, value: object): Effect.Effect<void> {
  return Effect.promise(() => fs.writeFile(path.join(f.project, "config.json"), encodeJson(value)));
}
