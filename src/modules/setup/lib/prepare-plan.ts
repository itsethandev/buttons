import { Effect } from "effect";

import {
  planProject,
  type ChangePlan,
  type PackageManager,
  type PlanError,
} from "../../planning/index.ts";
import { compare } from "../../policy/documents.ts";
import {
  BundleError,
  loadPolicy,
  qualifiedAnswers,
  resolveInputs,
  validateSources,
  type LoadedPolicy,
  type SavedIntent,
  type SourceConfig,
} from "../../policy/index.ts";
import type { SourceRevision, SourceStore } from "../../sources/index.ts";

export function resolvePolicySource(
  store: SourceStore,
  reference: string,
  commit?: string,
): Effect.Effect<SourceRevision & { readonly root: string }, BundleError> {
  // Keep source-resolution failures in the policy diagnostics returned by both workflows.
  return store.resolve(reference, commit).pipe(
    Effect.mapError(
      (error) =>
        new BundleError({
          bundle: error.reference,
          source: error.reference,
          field: "source",
          detail: error.detail,
        }),
    ),
  );
}

export function loadSources(
  configs: readonly SourceConfig[],
  store: SourceStore,
): Effect.Effect<LoadedPolicy, BundleError> {
  return Effect.gen(function* () {
    yield* validateSources(configs);
    const policies: LoadedPolicy[] = [];
    for (const config of configs.toSorted((a, b) => compare(a.repository, b.repository))) {
      const source = yield* resolvePolicySource(store, config.repository, config.commit);
      policies.push(yield* loadPolicy(source.root, config.bundles, source));
    }
    return {
      root: policies[0]?.root ?? "",
      sources: policies.flatMap((policy) => policy.sources),
      bundles: policies.flatMap((policy) => policy.bundles),
    };
  });
}

/** Previous pinned declarations identify cleanup, not historical output baselines. */
export function prepareSetupPlan(options: {
  readonly projectRoot: string;
  readonly policy: LoadedPolicy;
  readonly answers: unknown;
  readonly manager: PackageManager;
  readonly previous: SavedIntent | undefined;
  readonly sources: SourceStore;
}): Effect.Effect<ChangePlan, BundleError | PlanError> {
  return Effect.gen(function* () {
    const resolved = yield* resolveInputs(options.policy, options.answers);
    let previousBundles: LoadedPolicy["bundles"] = [];
    if (options.previous !== undefined) {
      const prior = yield* loadSources(options.previous.sources, options.sources);
      previousBundles = (yield* resolveInputs(prior, qualifiedAnswers(options.previous.sources)))
        .policy.bundles;
    }
    return yield* planProject(options.projectRoot, resolved, {
      manager: options.manager,
      previousBundles,
    });
  });
}
