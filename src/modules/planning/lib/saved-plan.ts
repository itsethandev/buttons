import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect, Schema } from "effect";

import { OperationError } from "../../../operation-error.ts";
import { BundleNote, PackageManager, type ChangePlan } from "../plan.ts";
import type { PlanError } from "./plan-errors.ts";
import { assertTargetUnchanged } from "./target-snapshot.ts";

const FileState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("absent") }),
  Schema.Struct({ kind: Schema.Literal("file"), base64: Schema.String, mode: Schema.Finite }),
]);
const Kind = Schema.Literals(["creation", "addition", "replacement", "removal", "noop"]);
const SavedPlan = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  generator: Schema.String,
  manager: PackageManager,
  plan: Schema.Struct({
    sources: Schema.Array(Schema.Struct({ repository: Schema.String, commit: Schema.String })),
    bundles: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        explicit: Schema.Boolean,
        requiredBy: Schema.Array(Schema.String),
      }),
    ),
    notes: Schema.Array(BundleNote),
    snapshot: Schema.Struct({
      root: Schema.String,
      files: Schema.Record(Schema.String, FileState),
    }),
    files: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        before: FileState,
        after: FileState,
        kind: Kind,
        conflict: Schema.Boolean,
        reasons: Schema.Array(Schema.String),
      }),
    ),
    packageEntries: Schema.Array(
      Schema.Struct({
        section: Schema.Literals(["dependencies", "devDependencies", "scripts"]),
        name: Schema.String,
        before: Schema.NullOr(Schema.String),
        after: Schema.NullOr(Schema.String),
        kind: Kind,
        conflict: Schema.Boolean,
      }),
    ),
    requiresConfirmation: Schema.Boolean,
    complete: Schema.Boolean,
    deferred: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
  }),
});
export type SavedPlan = typeof SavedPlan.Type;
const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new OperationError({ detail: cause instanceof Error ? cause.message : String(cause) }),
  });
const fail = (detail: string) => new OperationError({ detail });
const readJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  file: string,
  schema: S,
) =>
  io(() => fs.readFile(file, "utf8")).pipe(
    Effect.flatMap((text) =>
      Schema.decodeEffect(Schema.fromJsonString(schema), {
        onExcessProperty: "error",
      })(text),
    ),
    Effect.mapError((cause) => fail(`${file}: ${cause.message}`)),
  );

/** Content identity works for local edits and installed archives without Git metadata. */
function fingerprint(packageRoot: string) {
  return io(async () => {
    const hash = createHash("sha256");
    async function visit(relative: string): Promise<void> {
      const absolute = path.join(packageRoot, relative);
      const stat = await fs.lstat(absolute);
      if (stat.isDirectory()) {
        for (const name of (await fs.readdir(absolute)).toSorted()) {
          if (relative.startsWith("src/") && name === "tests") {
            continue;
          }
          await visit(`${relative}/${name}`);
        }
      } else if (stat.isFile()) {
        hash.update(JSON.stringify([relative, stat.mode & 0o777]));
        hash.update(await fs.readFile(absolute));
        hash.update("\0");
      } else {
        throw new Error(`Unsupported generator file: ${relative}`);
      }
    }
    for (const relative of ["package.json", "bin", "src", "schemas"]) {
      await visit(relative);
    }
    return hash.digest("hex");
  });
}

export function writeSavedPlan(
  plan: ChangePlan,
  options: { readonly manager: PackageManager; readonly packageRoot: string; readonly out: string },
): Effect.Effect<
  { readonly saved: SavedPlan; readonly output: string },
  OperationError | PlanError
> {
  return Effect.gen(function* () {
    const saved: SavedPlan = {
      schemaVersion: 2,
      generator: yield* fingerprint(options.packageRoot),
      manager: options.manager,
      plan: {
        ...plan,
        sources: plan.sources ?? [],
        bundles: plan.bundles ?? [],
        notes: plan.notes ?? [],
      },
    };
    const output = yield* writePlanFile(saved, options.out);
    return { saved, output };
  });
}

function writePlanFile(saved: SavedPlan, requested: string) {
  return Effect.gen(function* () {
    const output = path.join(
      yield* io(() => fs.realpath(path.dirname(requested))),
      path.basename(requested),
    );
    if (
      Object.keys(saved.plan.snapshot.files).some((relative) => {
        const target = path.join(saved.plan.snapshot.root, relative);
        return (
          output === target ||
          output.startsWith(`${target}${path.sep}`) ||
          target.startsWith(`${output}${path.sep}`)
        );
      })
    ) {
      return yield* fail(
        "Plan output must not overlap a target configuration or package-manager file",
      );
    }
    yield* assertTargetUnchanged(saved.plan.snapshot);
    // Never truncate an existing config, project file, or previously approved plan.
    yield* io(() =>
      fs.writeFile(output, `${JSON.stringify(saved, null, 2)}\n`, { flag: "wx", mode: 0o600 }),
    );
    return output;
  });
}

export function readSavedPlan(
  planFile: string,
  packageRoot: string,
): Effect.Effect<SavedPlan, OperationError> {
  return Effect.gen(function* () {
    const saved = yield* readJson(planFile, SavedPlan);
    if (!path.isAbsolute(saved.plan.snapshot.root)) {
      return yield* fail("Plan target must be an absolute path");
    }
    if (saved.generator !== (yield* fingerprint(packageRoot))) {
      return yield* fail(
        "Generator changed since planning; use the same generator or build a fresh plan",
      );
    }
    return saved;
  });
}
