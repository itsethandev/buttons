import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect, Schema } from "effect";

import {
  applyPlan,
  OperationError,
  type ApplicationError,
  type ApplicationReport,
  createDependencyAdapter,
  snapshotManagerEvidence,
  resolveTargetManager,
} from "../../application/index.ts";
import { assertTargetUnchanged, BundleNote, type PlanError } from "../../planning/index.ts";
import {
  discoverPolicy,
  createSourceStore,
  SourceConfig,
  qualifiedAnswers,
  type SourceStore,
  loadPreviousIntent,
  type BundleDeclaration,
  type BundleError,
  type SourceRevision,
} from "../../policy/index.ts";
import { loadSources, prepareSetupPlan } from "../../setup/index.ts";

const Manager = Schema.Literals(["npm", "pnpm", "yarn", "bun"]);
const Config = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  sources: Schema.Array(SourceConfig),
  packageManager: Schema.optionalKey(Manager),
});
const FileState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("absent") }),
  Schema.Struct({ kind: Schema.Literal("file"), base64: Schema.String, mode: Schema.Finite }),
]);
const Kind = Schema.Literals(["creation", "addition", "replacement", "removal", "noop"]);
const SavedPlan = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  generator: Schema.String,
  manager: Manager,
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

interface SourceInspection extends SourceRevision {
  readonly bundles: readonly {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly description: string;
    readonly inputs: NonNullable<BundleDeclaration["inputs"]>;
    readonly requires: readonly string[];
    readonly hidden: boolean;
  }[];
}

export function inspectSource(
  repository: string,
  sources: SourceStore = createSourceStore(),
): Effect.Effect<SourceInspection, BundleError> {
  return Effect.gen(function* () {
    const source = yield* sources.resolve(repository);
    const catalog = yield* discoverPolicy(source.root, source.repository);
    const describe = (bundle: (typeof catalog.bundles)[number]) => ({
      id: bundle.id,
      key: bundle.key,
      name: bundle.declaration.name,
      description: bundle.declaration.description,
      inputs: bundle.declaration.inputs ?? [],
      requires: bundle.declaration.requires ?? [],
      hidden: bundle.declaration.hidden ?? false,
    });
    return {
      repository: source.repository,
      commit: source.commit,
      bundles: catalog.bundles.map(describe),
    };
  });
}

export function savePlan(options: {
  projectRoot: string;
  packageRoot: string;
  configFile: string;
  out: string;
  sources?: SourceStore;
}): Effect.Effect<
  { readonly saved: typeof SavedPlan.Type; readonly output: string },
  OperationError | BundleError | PlanError
> {
  return Effect.gen(function* () {
    const { projectRoot, packageRoot, sources = createSourceStore() } = options;
    const config = yield* readJson(path.resolve(projectRoot, options.configFile), Config);
    const previous = yield* loadPreviousIntent(projectRoot);
    const policy = yield* loadSources(config.sources, sources);
    const resolution = yield* resolveTargetManager(projectRoot, config.packageManager);
    if (resolution.kind === "question") {
      return yield* fail(
        `${resolution.reason} Set packageManager in the config to one of: ${resolution.choices.join(", ")}. Evidence: ${resolution.evidence.length === 0 ? "none" : resolution.evidence.join(", ")}`,
      );
    }
    const plan = yield* prepareSetupPlan({
      projectRoot,
      policy,
      answers: qualifiedAnswers(config.sources),
      target: resolution.target,
      previous,
      sources,
    });
    const evidence = yield* snapshotManagerEvidence(projectRoot);
    const saved: typeof SavedPlan.Type = {
      schemaVersion: 2,
      generator: yield* fingerprint(packageRoot),
      manager: resolution.target.manager,
      plan: {
        ...plan,
        sources: plan.sources ?? [],
        bundles: plan.bundles ?? [],
        notes: plan.notes ?? [],
        snapshot: {
          root: plan.snapshot.root,
          files: { ...evidence.files, ...plan.snapshot.files },
        },
      },
    };
    const output = yield* writeSavedPlan(saved, path.resolve(projectRoot, options.out));
    return { saved, output };
  });
}

function writeSavedPlan(saved: typeof SavedPlan.Type, requested: string) {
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

export function applySavedPlan(
  planFile: string,
  packageRoot: string,
): Effect.Effect<ApplicationReport, OperationError | PlanError | ApplicationError> {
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
    yield* assertTargetUnchanged(saved.plan.snapshot);
    const resolution = yield* resolveTargetManager(saved.plan.snapshot.root, saved.manager);
    if (resolution.kind !== "resolved") {
      return yield* fail("Cannot resolve saved package manager");
    }
    const report = yield* applyPlan(saved.plan, {
      approved: true,
      dependencies: createDependencyAdapter(resolution.target),
    });
    return report;
  });
}
