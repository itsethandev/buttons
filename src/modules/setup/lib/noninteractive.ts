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
import {
  assertTargetUnchanged,
  PackageManager,
  readSavedPlan,
  writeSavedPlan,
  type PlanError,
  type SavedPlan,
} from "../../planning/index.ts";
import {
  discoverPolicy,
  SourceConfig,
  qualifiedAnswers,
  loadPreviousIntent,
  type BundleDeclaration,
  type BundleError,
} from "../../policy/index.ts";
import { createSourceStore, type SourceRevision, type SourceStore } from "../../sources/index.ts";
import { loadSources, prepareSetupPlan, resolvePolicySource } from "./prepare-plan.ts";

const SetupConfig = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(2),
    sources: Schema.Array(SourceConfig),
    packageManager: Schema.optionalKey(PackageManager),
  }),
);

export interface SourceInspection extends SourceRevision {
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
    const source = yield* resolvePolicySource(sources, repository);
    const catalog = yield* discoverPolicy(source.root, source.repository);
    return {
      repository: source.repository,
      commit: source.commit,
      bundles: catalog.bundles.map(({ id, key, declaration }) => ({
        id,
        key,
        name: declaration.name,
        description: declaration.description,
        inputs: declaration.inputs ?? [],
        requires: declaration.requires ?? [],
        hidden: declaration.hidden ?? false,
      })),
    };
  });
}

function readSetupConfig(file: string) {
  const invalid = (cause: unknown) =>
    new OperationError({
      detail: `${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  return Effect.tryPromise({
    try: () => fs.readFile(file, "utf8"),
    catch: invalid,
  }).pipe(
    Effect.flatMap((text) =>
      Schema.decodeEffect(SetupConfig, { onExcessProperty: "error" })(text).pipe(
        Effect.mapError(invalid),
      ),
    ),
  );
}

export function savePlan(options: {
  projectRoot: string;
  packageRoot: string;
  configFile: string;
  out: string;
  sources?: SourceStore;
}): Effect.Effect<
  { readonly saved: SavedPlan; readonly output: string },
  OperationError | BundleError | PlanError
> {
  return Effect.gen(function* () {
    const { projectRoot, packageRoot, sources = createSourceStore() } = options;
    const config = yield* readSetupConfig(path.resolve(projectRoot, options.configFile));
    const previous = yield* loadPreviousIntent(projectRoot);
    const policy = yield* loadSources(config.sources, sources);
    const resolution = yield* resolveTargetManager(projectRoot, config.packageManager);
    if (resolution.kind === "question") {
      return yield* new OperationError({
        detail: `${resolution.reason} Set packageManager in the config to one of: ${resolution.choices.join(", ")}. Evidence: ${resolution.evidence.length === 0 ? "none" : resolution.evidence.join(", ")}`,
      });
    }
    const plan = yield* prepareSetupPlan({
      projectRoot,
      policy,
      answers: qualifiedAnswers(config.sources),
      manager: resolution.target.manager,
      previous,
      sources,
    });
    const evidence = yield* snapshotManagerEvidence(projectRoot);
    return yield* writeSavedPlan(
      {
        ...plan,
        snapshot: {
          root: plan.snapshot.root,
          files: { ...evidence.files, ...plan.snapshot.files },
        },
      },
      {
        manager: resolution.target.manager,
        packageRoot,
        out: path.resolve(projectRoot, options.out),
      },
    );
  });
}

export function applySavedPlan(
  planFile: string,
  packageRoot: string,
): Effect.Effect<ApplicationReport, OperationError | PlanError | ApplicationError> {
  return Effect.gen(function* () {
    const saved = yield* readSavedPlan(planFile, packageRoot);
    yield* assertTargetUnchanged(saved.plan.snapshot);
    const resolution = yield* resolveTargetManager(saved.plan.snapshot.root, saved.manager);
    if (resolution.kind !== "resolved") {
      return yield* new OperationError({ detail: "Cannot resolve saved package manager" });
    }
    return yield* applyPlan(saved.plan, {
      approved: true,
      dependencies: createDependencyAdapter(resolution.target),
    });
  });
}
