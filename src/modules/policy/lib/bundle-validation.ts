import { Effect } from "effect";

import type { BundleError } from "./bundle-errors.ts";
import { checkPath, identifier, unique, validate, type Check, type Context } from "./bundle-io.ts";
import type { BundleDeclaration, FileDeclaration } from "./bundle-types.ts";

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
type Input = NonNullable<BundleDeclaration["inputs"]>[number];
type CheckedDeclaration = {
  readonly validFiles: readonly FileDeclaration[];
  readonly validInputs: readonly Input[];
  readonly requires: readonly string[];
};
function* scriptRules(ctx: Context, declaration: BundleDeclaration) {
  for (const [name, command] of Object.entries(declaration.scripts ?? {})) {
    yield validate(
      ctx,
      `scripts.${name}`,
      !name.startsWith("buttons:") && /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(name),
      "Expected a script name outside the reserved buttons: namespace",
    );
    yield validate(
      ctx,
      `scripts.${name}`,
      !(typeof command === "string" ? command : command.command).includes("\0"),
      "Script must not contain NUL",
    );
    if (typeof command !== "string") {
      yield validate(
        ctx,
        `scripts.${name}.replaces`,
        identifier.test(command.replaces),
        "Replacement targets must use source-local bundle IDs",
      );
    }
  }
}
function* dependencyRules(ctx: Context, declaration: BundleDeclaration) {
  for (const section of ["dependencies", "devDependencies"] as const) {
    for (const [name, requirement] of Object.entries(declaration[section] ?? {})) {
      yield validate(ctx, `${section}.${name}`, packageName.test(name), "Invalid npm package name");
      yield validate(
        ctx,
        `${section}.${name}`,
        // oxlint-disable-next-line no-control-regex -- Reject control characters in package requirements.
        !/[\x00-\x1f\x7f]/.test(requirement),
        "Dependency requirement must not contain control characters",
      );
    }
  }
  for (const name of Object.keys(declaration.dependencies ?? {})) {
    yield validate(
      ctx,
      `devDependencies.${name}`,
      !Object.hasOwn(declaration.devDependencies ?? {}, name),
      "A package cannot be declared in both dependency sections of one bundle",
    );
  }
}
function* inputRules(ctx: Context, input: Input, index: number) {
  const field = `inputs[${index}]`;
  yield validate(
    ctx,
    `${field}.id`,
    identifier.test(input.id),
    "Expected a lowercase hyphenated ID",
  );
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
    yield* checkItem(scriptRules(ctx, declaration), check);
    yield* checkItem(dependencyRules(ctx, declaration), check);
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
  yield checkPath(ctx, `${field}.source`, file.source);
  yield checkPath(ctx, `${field}.target`, file.target);
  yield validate(
    ctx,
    `${field}.source`,
    file.source.startsWith("files/"),
    "File sources must be under files/",
  );
  yield validate(
    ctx,
    `${field}.target`,
    !["package.json", ".buttons.json"].includes(file.target.toLowerCase()),
    "Package and saved-state files use dedicated contracts",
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
