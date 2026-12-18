import { Effect } from "effect";

import type { BundleError } from "./bundle-errors.ts";
import { checkPath, identifier, unique, validate, type Check, type Context } from "./bundle-io.ts";
import { reference } from "./bundle-native.ts";
import type { BundleDeclaration, BundleInfo, FileDeclaration } from "./bundle-types.ts";

type Input = NonNullable<BundleDeclaration["inputs"]>[number];
type CheckedDeclaration = {
  readonly validFiles: readonly FileDeclaration[];
  readonly validInputs: readonly Input[];
  readonly requires: readonly string[];
};
function* multiselectRules(
  ctx: Context,
  field: string,
  input: Extract<Input, { type: "multiselect" }>,
) {
  yield unique(ctx, `${field}.options`, input.options);
  yield unique(ctx, `${field}.default`, input.default ?? []);
  yield validate(
    ctx,
    field,
    input.allowEmpty === true || input.default?.length !== 0,
    "Empty multiselect default requires allowEmpty",
  );
  yield validate(
    ctx,
    field,
    input.default?.every((option) => input.options.includes(option)) !== false,
    "Invalid multiselect default",
  );
}
function* inputRules(ctx: Context, input: Input, index: number) {
  const field = `inputs[${index}]`;
  yield validate(
    ctx,
    `${field}.id`,
    identifier.test(input.id),
    "Expected a lowercase hyphenated ID",
  );
  yield validate(
    ctx,
    field,
    input.skipIfPresent === undefined || input.type === "choice",
    "Only a choice can skip prompting for an existing field",
  );
  for (const lookup of [input.suggestFrom, input.skipIfPresent]) {
    if (lookup !== undefined) {
      yield checkPath(ctx, field, lookup.file);
      yield validate(ctx, field, lookup.field.startsWith("/"), "Expected a JSON pointer");
    }
  }
  if (input.type === "multiselect") {
    yield* multiselectRules(ctx, field, input);
    return;
  }
  if (input.type === "choice") {
    yield unique(ctx, `${field}.options`, input.options);
    yield validate(
      ctx,
      `${field}.default`,
      input.default === undefined || input.options.includes(input.default),
      "Default must be one of the declared choices",
    );
    return;
  }
  if (input.destination !== undefined) {
    yield checkPath(ctx, `${field}.destination.file`, input.destination.file);
    yield validate(
      ctx,
      `${field}.destination.field`,
      input.destination.field.length > 0 &&
        input.destination.field.every(
          (key) =>
            typeof key !== "string" || !["__proto__", "prototype", "constructor"].includes(key),
        ),
      "Expected a nonempty field path without prototype keys",
    );
  }
  if (input.default !== undefined) {
    yield validate(
      ctx,
      `${field}.default`,
      typeof input.default === (input.type === "path" ? "string" : input.type),
      "Default must match the declared input type",
    );
    if (input.type === "path" && typeof input.default === "string") {
      yield checkPath(ctx, `${field}.default`, input.default);
    }
  }
}

function checkItem(rules: Iterable<Effect.Effect<void, BundleError>>, check: Check) {
  return Effect.gen(function* () {
    let valid = true;
    for (const rule of rules) {
      if ((yield* check(rule.pipe(Effect.as(true)))) === undefined) {
        valid = false;
      }
    }
    return valid;
  });
}

/** Validate declaration semantics after decoding the structural schema. */
export function checkDeclaration(
  ctx: Context,
  declaration: BundleDeclaration,
  check: Check,
): Effect.Effect<CheckedDeclaration, BundleError> {
  return Effect.gen(function* () {
    yield* check(unique(ctx, "requires", declaration.requires ?? []));
    const requires: string[] = [];
    for (const id of declaration.requires ?? []) {
      const valid = yield* check(
        validate(
          ctx,
          "requires",
          identifier.test(id),
          `Dependencies must use source-local bundle IDs, got "${id}"`,
        ).pipe(Effect.as(id)),
      );
      if (valid !== undefined) {
        requires.push(valid);
      }
    }
    const files = declaration.files ?? [];
    yield* check(
      unique(
        ctx,
        "files.target",
        files.map((file) => file.target),
      ),
    );
    const validFiles: FileDeclaration[] = [];
    for (const [index, file] of files.entries()) {
      if (yield* checkItem(fileRules(ctx, file, index), check)) {
        validFiles.push(file);
      }
    }
    const inputs = declaration.inputs ?? [];
    yield* check(
      unique(
        ctx,
        "inputs.id",
        inputs.map((input) => input.id),
      ),
    );
    const validInputs: Input[] = [];
    for (const [index, input] of inputs.entries()) {
      if (yield* checkItem(inputRules(ctx, input, index), check)) {
        validInputs.push(input);
      }
    }
    return {
      validFiles,
      validInputs,
      requires,
    };
  });
}
function* fileRules(ctx: Context, file: FileDeclaration, index: number) {
  const field = `files[${index}]`;
  if (file.unlessExists !== undefined) {
    yield checkPath(ctx, field, file.unlessExists);
    yield validate(
      ctx,
      field,
      file.operation === "compose" &&
        file.defaultMode === "seed" &&
        Object.keys(file.fields ?? {}).length === 0,
      "unlessExists requires a seed-only composition",
    );
  }
  yield checkPath(ctx, `${field}.source`, file.source);
  yield checkPath(ctx, `${field}.target`, file.target.replaceAll(reference, "path"));
  yield validate(
    ctx,
    field,
    file.ifExists !== true || file.operation === "compose",
    "ifExists requires compose",
  );
  yield validate(
    ctx,
    `${field}.source`,
    file.source.startsWith("files/"),
    "File sources must be under files/",
  );
  yield validate(
    ctx,
    `${field}.target`,
    file.target.toLowerCase() !== ".buttons.json",
    "The root .buttons.json is reserved for saved state",
  );
  yield validate(
    ctx,
    field,
    file.operation === "compose"
      ? file.format !== undefined
      : file.fields === undefined && file.defaultMode === undefined,
    "Compose requires a JSON format; fields and defaultMode apply only to compose",
  );
  for (const [pointer, options] of Object.entries(file.fields ?? {})) {
    if (options.replaces !== undefined) {
      yield validate(
        ctx,
        `${field}.fields[${pointer}].replaces`,
        identifier.test(options.replaces),
        "Replacement targets must use source-local bundle IDs",
      );
    }
    yield validate(
      ctx,
      `${field}.fields[${pointer}]`,
      pointer.startsWith("/") &&
        !/~(?![01])/u.test(pointer) &&
        !pointer
          .split("/")
          .some((key) =>
            ["__proto__", "constructor", "prototype"].includes(
              key.replaceAll("~1", "/").replaceAll("~0", "~"),
            ),
          ),
      "Expected a safe JSON Pointer",
    );
  }
}

export function checkIntegrations(
  bundles: ReadonlyMap<string, (CheckedDeclaration & { readonly info: BundleInfo }) | null>,
  check: Check,
): Effect.Effect<void, BundleError> {
  return Effect.gen(function* () {
    for (const bundle of bundles.values()) {
      if (bundle === null) {
        continue;
      }
      const { info, requires } = bundle;
      const scope = { bundle: info.key, source: info.source };
      const activation = info.declaration.activateWhen;
      if (activation !== undefined) {
        yield* check(
          validate(
            scope,
            "activateWhen",
            info.declaration.hidden === true && requires.length === 0,
            "Integrations must be hidden and cannot require bundles",
          ),
        );
        const ids = activation.all.map((item) => item.selected);
        yield* check(unique(scope, "activateWhen", ids));
        yield* check(
          validate(
            scope,
            "activateWhen",
            ids.every(
              (id) =>
                bundles.has(id) && bundles.get(id)?.info.declaration.activateWhen === undefined,
            ),
            "Activation requires ordinary bundles from the same source",
          ),
        );
      }
      yield* check(
        validate(
          scope,
          "requires",
          requires.every((id) => bundles.get(id)?.info.declaration.activateWhen === undefined),
          "Cannot require an automatic integration",
        ),
      );
    }
  });
}
