import { Effect, Schema } from "effect";

import {
  applyPlan,
  type ApplicationError,
  type ApplicationDependencies,
  type ApplicationReport,
  OperationError,
  createDependencyAdapter,
  resolveTargetManager,
  type ManagerResolution,
  type TargetManager,
} from "../../application/index.ts";
import { type ChangePlan, type PlanError, type PackageManager } from "../../planning/index.ts";
import {
  discoverPolicy,
  enumerateInputs,
  loadPreviousIntent,
  qualifiedAnswers,
  type SourceConfig,
  type BundleError,
  type BundleInfo,
  type LoadedPolicy,
  type DeclaredInput,
  type Answer,
  type SavedIntent,
} from "../../policy/index.ts";
import { createSourceStore, repositoryIdentity, type SourceStore } from "../../sources/index.ts";
import { loadSources, prepareSetupPlan, resolvePolicySource } from "./prepare-plan.ts";
export class Cancelled extends Schema.TaggedError<
  Cancelled,
  {
    readonly brand: unique symbol;
  }
>()("Cancelled", {}) {}
type Question<A> = Effect.Effect<A, Cancelled | OperationError>;
export type SetupNotice =
  | { readonly kind: "no-sources" }
  | {
      readonly kind: "retired-selections";
      readonly repository: string;
      readonly ids: readonly string[];
    }
  | {
      readonly kind: "included-dependency";
      readonly bundle: string;
      readonly requiredBy: readonly string[];
    };
type SetupConfirmation =
  | { readonly kind: "replace-retired"; readonly ids: readonly string[] }
  | { readonly kind: "apply" };

export interface SetupPresentation {
  readonly choices: (
    source: string,
    options: readonly BundleInfo[],
    previous: readonly string[],
  ) => Question<readonly string[]>;
  readonly input: (declaration: DeclaredInput) => Question<Answer>;
  readonly manager: (
    question: Extract<
      ManagerResolution,
      {
        kind: "question";
      }
    >,
  ) => Question<PackageManager>;
  readonly confirm: (question: SetupConfirmation) => Question<boolean>;
  readonly note: (notice: SetupNotice) => void;
  readonly plan: (plan: ChangePlan) => void;
  readonly applying: () => void;
  readonly complete: (report: ApplicationReport) => void;
}
export interface SetupOptions {
  readonly interactive: boolean;
  readonly projectRoot: string;
  readonly presentation: SetupPresentation;
  readonly command?: "add" | "update" | "remove";
  readonly repository?: string;
  readonly sources?: SourceStore;
  readonly dependencies?: (target: TargetManager) => ApplicationDependencies;
}
function changeSources(
  configs: readonly SourceConfig[],
  options: SetupOptions,
  store: SourceStore,
) {
  return Effect.gen(function* () {
    const { command } = options;
    if (command === undefined) {
      return [...configs];
    }
    const repository =
      options.repository === undefined
        ? undefined
        : yield* Effect.try({
            try: () => repositoryIdentity(options.repository ?? ""),
            catch: (cause) => new OperationError({ detail: String(cause) }),
          });
    if (command === "add") {
      if (repository === undefined) {
        return yield* new OperationError({ detail: "add requires owner/repo" });
      }
      if (configs.some((source) => source.repository === repository)) {
        return [...configs];
      }
      const source = yield* resolvePolicySource(store, repository);
      return [
        ...configs,
        { repository: source.repository, commit: source.commit, bundles: [], answers: {} },
      ];
    }
    if (repository !== undefined && !configs.some((source) => source.repository === repository)) {
      return yield* new OperationError({ detail: `Source ${repository} is not configured` });
    }
    if (command === "remove") {
      if (repository === undefined) {
        return yield* new OperationError({ detail: "remove requires owner/repo" });
      }
      return configs.filter((source) => source.repository !== repository);
    }
    return yield* Effect.forEach(configs, (config) => {
      if (repository !== undefined && config.repository !== repository) {
        return Effect.succeed(config);
      }
      return resolvePolicySource(store, config.repository).pipe(
        Effect.map((source) => ({ ...config, commit: source.commit })),
      );
    });
  });
}
function pickSource(
  config: SourceConfig,
  ui: SetupPresentation,
  store: SourceStore,
  repairOnly: boolean,
) {
  return Effect.gen(function* () {
    const source = yield* resolvePolicySource(store, config.repository, config.commit);
    const catalog = yield* discoverPolicy(source.root, source.repository);
    const visible = catalog.bundles.filter((bundle) => bundle.declaration.hidden !== true);
    const retired = config.bundles.filter((id) => !visible.some((bundle) => bundle.id === id));
    if (repairOnly && retired.length === 0) {
      return config;
    }
    if (retired.length > 0) {
      ui.note({ kind: "retired-selections", repository: config.repository, ids: retired });
    }
    const bundles = yield* ui.choices(
      config.repository,
      visible,
      config.bundles.filter((id) => !retired.includes(id)),
    );
    if (retired.length > 0 && !(yield* ui.confirm({ kind: "replace-retired", ids: retired }))) {
      return undefined;
    }
    return { ...config, bundles };
  });
}
function pickSources(configs: readonly SourceConfig[], options: SetupOptions, store: SourceStore) {
  return Effect.gen(function* () {
    const result: SourceConfig[] = [];
    const repository = options.repository?.toLowerCase();
    for (const config of configs) {
      const targeted =
        options.command === "add" || (options.command === "update" && repository !== undefined);
      if (options.command === "remove" || (targeted && config.repository !== repository)) {
        result.push(config);
        continue;
      }
      const next = yield* pickSource(
        config,
        options.presentation,
        store,
        options.command === "update",
      );
      if (next === undefined) {
        return undefined;
      }
      result.push(next);
    }
    return result;
  });
}
function explainDependencies(policy: LoadedPolicy, ui: SetupPresentation) {
  for (const bundle of policy.bundles) {
    const explicit =
      policy.sources
        .find((source) => source.repository === bundle.repository)
        ?.bundles.includes(bundle.id) === true;
    if (explicit) {
      continue;
    }
    const requiredBy = policy.bundles
      .filter(
        (other) =>
          other.repository === bundle.repository &&
          other.declaration.requires?.includes(bundle.id) === true,
      )
      .map((other) => other.key);
    ui.note({ kind: "included-dependency", bundle: bundle.key, requiredBy });
  }
}
function collectAnswers(
  policy: LoadedPolicy,
  previous: SavedIntent | undefined,
  options: SetupOptions,
) {
  return Effect.gen(function* () {
    const saved = qualifiedAnswers(previous?.sources ?? []);
    const answers: Record<string, Record<string, Answer>> = {};
    for (const declaration of yield* enumerateInputs(policy, previous)) {
      const editable =
        options.command === undefined ||
        (options.command === "add" &&
          declaration.bundle.startsWith(`${options.repository?.toLowerCase() ?? ""}:`));
      const prior = saved[declaration.bundle]?.[declaration.input.id];
      const value =
        !editable && prior !== undefined && prior === declaration.initialValue
          ? prior
          : yield* options.presentation.input(declaration);
      (answers[declaration.bundle] ??= {})[declaration.input.id] = value;
    }
    return answers;
  });
}
function chooseManager(projectRoot: string, ui: SetupPresentation) {
  return Effect.gen(function* () {
    let manager = yield* resolveTargetManager(projectRoot);
    if (manager.kind === "question") {
      manager = yield* resolveTargetManager(projectRoot, yield* ui.manager(manager));
    }
    if (manager.kind !== "resolved") {
      return yield* new OperationError({ detail: "Choose a supported package manager" });
    }
    return manager.target;
  });
}
export function setup(options: SetupOptions): Effect.Effect<
  | ApplicationReport
  | {
      readonly status: "declined" | "no-sources";
    },
  Cancelled | OperationError | BundleError | PlanError | ApplicationError
> {
  return Effect.gen(function* () {
    if (!options.interactive) {
      return yield* new OperationError({
        detail:
          "Interactive commands require a terminal. For headless usage, use source inspect, plan, or apply.",
      });
    }
    const ui = options.presentation;
    const store = options.sources ?? createSourceStore();
    const previous = yield* loadPreviousIntent(options.projectRoot);
    const proposed = yield* changeSources(previous?.sources ?? [], options, store);
    if (proposed.length === 0 && options.command !== "remove") {
      ui.note({ kind: "no-sources" });
      return { status: "no-sources" as const };
    }
    const configs = yield* pickSources(proposed, options, store);
    if (configs === undefined) {
      return { status: "declined" as const };
    }
    const policy = yield* loadSources(configs, store);
    explainDependencies(policy, ui);
    const answers = yield* collectAnswers(policy, previous, options);
    const target = yield* chooseManager(options.projectRoot, ui);
    const plan = yield* prepareSetupPlan({
      projectRoot: options.projectRoot,
      policy,
      answers,
      manager: target.manager,
      previous,
      sources: store,
    });
    const dependencies = (options.dependencies ?? createDependencyAdapter)(target);
    ui.plan(plan);
    if (!(yield* ui.confirm({ kind: "apply" }))) {
      return { status: "declined" as const };
    }
    ui.applying();
    const report = yield* applyPlan(plan, { approved: true, dependencies });
    ui.complete(report);
    return report;
  });
}
