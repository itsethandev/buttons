import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect } from "effect";

import type { SourceRevision } from "../../sources/index.ts";
import type { BundleError } from "./bundle-errors.ts";
import {
  compare,
  decode,
  directory,
  fail,
  failFast,
  identifier,
  io,
  json,
  readText,
  unique,
  validate,
  type Check,
  type Context,
} from "./bundle-io.ts";
import { reference, segments, nativeFiles } from "./bundle-native.ts";
import {
  BundleDeclaration,
  type BundleInfo,
  type LoadedPolicy,
  type NativeFile,
  type PolicyCatalog,
  type PolicySelections,
} from "./bundle-types.ts";
import { checkDeclaration } from "./bundle-validation.ts";

function readBundle(ctx: Context, id: string, check: Check) {
  return Effect.gen(function* () {
    const dir = path.join(ctx.source, id);
    const entry = { ...ctx, source: dir };
    const stat = yield* io(entry, () => fs.lstat(dir));
    if (stat.isFile() && id === "README.md") {
      return undefined;
    }
    yield* validate(
      entry,
      "$",
      identifier.test(id) && stat.isDirectory(),
      "Expected a lowercase hyphenated bundle directory (or README.md)",
    );
    const source = path.join(dir, "bundle.json");
    const context = { bundle: `${ctx.bundle}:${id}`, source };
    const children = yield* directory({ ...context, source: dir });
    yield* check(
      validate(
        { ...context, source: dir },
        "$",
        children.every((child) => child === "bundle.json" || child === "files"),
        "Bundle directories contain only bundle.json and files/; remove other entries (including installers)",
      ),
    );
    const declaration = yield* decode(
      context,
      BundleDeclaration,
      yield* json(context, yield* readText(context), false),
    );
    const checked = yield* checkDeclaration(context, declaration, check);
    const info: BundleInfo = {
      id,
      key: context.bundle,
      repository: ctx.bundle,
      directory: dir,
      source,
      declaration,
    };
    return { info, ...checked };
  });
}

type ScannedBundle = Exclude<Effect.Success<ReturnType<typeof readBundle>>, undefined>;

function scanPolicy(ctx: Context, entries: readonly string[], check: Check) {
  return Effect.gen(function* () {
    yield* check(unique(ctx, "$", entries));
    const bundles = new Map<string, ScannedBundle | null>();
    for (const id of entries) {
      const bundle = yield* check(readBundle(ctx, id, check));
      if (bundle !== undefined) {
        bundles.set(id, bundle);
      } else if (identifier.test(id)) {
        // A rejected declaration is already diagnosed, not a missing dependency.
        bundles.set(id, null);
      }
    }
    return bundles;
  });
}

/** Discover only declarations. Source identity is provided by the fetcher, never by policy content. */
export function discoverPolicy(
  policyRoot: string,
  repository: string,
): Effect.Effect<PolicyCatalog, BundleError> {
  return Effect.gen(function* () {
    const root = path.resolve(policyRoot);
    const ctx = { bundle: repository, source: root };
    const bundles = yield* scanPolicy(ctx, yield* directory(ctx), failFast);
    return {
      root,
      bundles: Array.from(bundles.values()).flatMap((bundle) =>
        bundle === null ? [] : [bundle.info],
      ),
    };
  });
}

function resolveBundles(
  ctx: Context,
  bundles: ReadonlyMap<string, ScannedBundle | null>,
  check: Check,
  selections?: readonly string[],
) {
  return Effect.gen(function* () {
    const selected: ScannedBundle[] = [];
    const complete = new Set<string>();
    const visiting = new Set<string>();
    const visit = (id: string, requiredBy?: BundleInfo): Effect.Effect<void, BundleError> =>
      Effect.gen(function* () {
        const context =
          requiredBy === undefined ? ctx : { bundle: requiredBy.key, source: requiredBy.source };
        if (visiting.has(id)) {
          const cycle = Array.from(visiting);
          yield* check(
            Effect.fail(
              fail(
                context,
                "requires",
                `Dependency cycle: ${[...cycle.slice(cycle.indexOf(id)), id].join(" -> ")}; remove a requirement to break the cycle`,
              ),
            ),
          );
          return;
        }
        if (complete.has(id)) {
          return;
        }
        const bundle = bundles.get(id);
        if (bundle === undefined) {
          yield* check(
            Effect.fail(
              fail(
                context,
                "requires",
                `Missing bundle ${id}, required by ${requiredBy?.id ?? "explicit selection"}; add the bundle or correct the ID`,
              ),
            ),
          );
          return;
        }
        if (bundle === null) {
          return;
        }
        visiting.add(id);
        for (const dependency of bundle.requires.toSorted(compare)) {
          yield* visit(dependency, bundle.info);
        }
        visiting.delete(id);
        complete.add(id);
        selected.push(bundle);
      });
    for (const id of (selections ?? Array.from(bundles.keys())).toSorted(compare)) {
      if (selections !== undefined && bundles.get(id)?.info.declaration.hidden === true) {
        return yield* fail(
          ctx,
          "bundles",
          `Bundle ${id} is dependency-only; revise the explicit selection`,
        );
      }
      yield* visit(id);
    }
    return selected;
  });
}

type Input = ScannedBundle["validInputs"][number];
function matches(input: Input, condition: NonNullable<Input["when"]>) {
  if ("contains" in condition) {
    return input.type === "multiselect" && input.options.includes(condition.contains);
  }
  const value = condition.equals;
  return input.type === "choice"
    ? typeof value === "string" && input.options.includes(value)
    : typeof value === (input.type === "path" ? "string" : input.type);
}
function checkConditions(
  { info, validInputs, validFiles }: ScannedBundle,
  lookup: (owner: string, id: string | undefined) => Input | undefined,
  check: Check,
) {
  return Effect.gen(function* () {
    const ctx = { bundle: info.key, source: info.source };
    const fields = validFiles.flatMap((file) => Object.values(file.fields ?? {}));
    const steps = fields.flatMap((field) => Object.values(field.stepWhen ?? {}));
    for (const item of [
      ...validInputs,
      ...validFiles,
      ...fields,
      ...steps.map((when) => ({ when })),
      ...(info.declaration.notes ?? []),
    ]) {
      if (item.when === undefined) {
        continue;
      }
      const [owner, id] = item.when.input.includes(":")
        ? item.when.input.split(":")
        : [info.id, item.when.input];
      const input = lookup(owner ?? "", id);
      const earlier =
        owner !== info.id ||
        !("prompt" in item) ||
        validInputs.indexOf(input ?? item) < validInputs.indexOf(item);
      const valid = input !== undefined && earlier && matches(input, item.when);
      yield* check(
        validate(
          ctx,
          item.when.input,
          valid,
          "Expected a matching condition on an earlier input or direct requirement",
        ),
      );
    }
  });
}
function validReference(
  input: Input | undefined,
  file: NativeFile,
  location: { target: boolean; command: boolean; whole: boolean },
  encoded: boolean,
) {
  if (input === undefined) {
    return false;
  }
  if (location.target) {
    return !encoded && input.type === "path";
  }
  if (encoded) {
    return file.format === "text" && file.operation === "seed" && !file.executable;
  }
  if (file.format === "text" || location.command) {
    return input.type === "choice";
  }
  return location.whole || input.type === "choice" || input.type === "path";
}
function loadFiles(
  bundle: ScannedBundle,
  catalog: ReadonlyMap<string, ScannedBundle | null>,
  check: Check,
) {
  return Effect.gen(function* () {
    const { info, validFiles, validInputs } = bundle;
    const loaded = yield* nativeFiles(info, validFiles, validInputs, check);
    const allowed = [info.id, ...bundle.requires];
    const ctx = { bundle: info.key, source: info.source };
    function lookup(owner: string, id: string | undefined) {
      return allowed.includes(owner)
        ? catalog.get(owner)?.validInputs.find((input) => input.id === id)
        : undefined;
    }
    yield* checkConditions(bundle, lookup, check);
    for (const file of loaded.files) {
      for (const { content, target, command } of [
        { content: file.path, target: true, command: false },
        ...segments(file).map((segment) => ({
          content: segment.content,
          target: false,
          command: segment.command,
        })),
      ]) {
        for (const [token, owner, id, encoding] of content.matchAll(reference)) {
          const input = lookup(owner ?? "", id);
          const location = { target, command: command === true, whole: content === token };
          const valid = validReference(input, file, location, encoding !== undefined);
          yield* check(
            validate(
              { ...ctx, source: file.source },
              token,
              valid,
              target
                ? "Expected a path from this bundle or a direct requirement"
                : "Expected a choice or compatible JSON input from this bundle or a direct requirement",
            ),
          );
        }
      }
    }
    return loaded;
  });
}

/** Resolve a source-local dependency graph in deterministic dependency-first order. */
export function loadPolicy(
  policyRoot: string,
  selections: PolicySelections,
  revision: SourceRevision,
): Effect.Effect<LoadedPolicy, BundleError> {
  return Effect.gen(function* () {
    const root = path.resolve(policyRoot);
    const ctx = { bundle: revision.repository, source: root };
    const catalog = yield* scanPolicy(ctx, yield* directory(ctx), failFast);
    yield* unique(ctx, "bundles", selections);
    const selected = yield* resolveBundles(ctx, catalog, failFast, selections);
    const bundles = yield* Effect.forEach(selected, (bundle) =>
      loadFiles(bundle, catalog, failFast),
    );
    return {
      root,
      sources: [{ ...revision, root, bundles: selections.toSorted(compare) }],
      bundles,
    };
  });
}

/** Check the local policy directory without selecting bundles or composing a project plan. */
export function validatePolicy(policyRoot: string): Effect.Effect<readonly BundleError[]> {
  return Effect.gen(function* () {
    const ctx = { bundle: "local policy", source: path.resolve(policyRoot) };
    const diagnostics = new Map<string, BundleError>();
    const record = (error: BundleError) => diagnostics.set(error.message, error);
    const check: Check = (effect) =>
      Effect.catch(effect, (error) =>
        Effect.sync(() => {
          record(error);
          return undefined;
        }),
      );
    yield* Effect.gen(function* () {
      const entries = yield* directory(ctx);
      const catalog = yield* scanPolicy(ctx, entries, check);
      if (catalog.size === 0 && diagnostics.size === 0) {
        return yield* fail(
          ctx,
          "$",
          "No bundles found; add a bundle directory with a bundle.json under policy/",
        );
      }
      const bundles = yield* resolveBundles(ctx, catalog, check);
      for (const bundle of bundles) {
        yield* loadFiles(bundle, catalog, check);
      }
      return undefined;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          record(error);
        }),
      ),
    );
    return Array.from(diagnostics.values());
  });
}
