import * as path from "node:path";

import { Effect } from "effect";
import { visit as visitJson, type Edit } from "jsonc-parser";

import { canonical, commandSteps, isArray, isObject } from "../documents.ts";
import type { BundleError } from "./bundle-errors.ts";
import {
  checkPath,
  directory,
  json,
  readText,
  unique,
  validate,
  type Check,
  type Context,
} from "./bundle-io.ts";
import type {
  BundleInfo,
  FileDeclaration,
  JsonValue,
  LoadedBundle,
  NativeFile,
} from "./bundle-types.ts";

function checkComposition(
  ctx: Context,
  declaration: FileDeclaration,
  value: JsonValue,
  check: Check,
) {
  return Effect.gen(function* () {
    const fields: Record<string, NativeFile["fields"][string]> = {};
    if (declaration.operation !== "compose") {
      return fields;
    }
    yield* validate(ctx, "$", isObject(value), "Compose contributions must be objects");
    const values = new Map<string, JsonValue>();
    const visit = (node: JsonValue, at: string, inherited: "seed" | "replace") => {
      const options = declaration.fields?.[at];
      const mode = options?.mode ?? inherited;
      if (at !== "") {
        fields[at] = { ...options, mode };
        values.set(at, node);
      }
      if (isObject(node)) {
        for (const [key, child] of Object.entries(node)) {
          visit(child, `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, mode);
        }
      } else if (
        isArray(node) &&
        Object.keys(declaration.fields ?? {}).some((key) => key.startsWith(`${at}/`))
      ) {
        node.forEach((child, index) => visit(child, `${at}/${index}`, mode));
      }
    };
    visit(value, "", declaration.defaultMode ?? "replace");
    for (const [pointer, options] of Object.entries(declaration.fields ?? {})) {
      const field = values.get(pointer);
      const exists = yield* check(
        validate(
          ctx,
          pointer,
          field !== undefined,
          "Declared field must exist and use object keys or array indexes",
        ).pipe(Effect.as(true)),
      );
      if (exists === undefined) {
        continue;
      }
      if (options.stepWhen !== undefined) {
        const steps = commandSteps(field);
        yield* check(
          validate(
            ctx,
            pointer,
            options.merge === "command-chain" &&
              Object.keys(options.stepWhen).every((step) => steps?.includes(step) === true),
            "stepWhen keys must match declared command-chain steps",
          ),
        );
      }
      if (options.merge !== undefined) {
        yield* check(
          validate(
            ctx,
            pointer,
            !Object.keys(declaration.fields ?? {}).some((key) => key.startsWith(`${pointer}/`)),
            "Cannot declare indexed fields within an append-unique array",
          ),
        );
        yield* check(
          validate(
            ctx,
            pointer,
            options.merge === "command-chain"
              ? commandSteps(field) !== undefined
              : Array.isArray(field),
            options.merge === "command-chain"
              ? "Expected simple commands separated by &&"
              : "Declared array operation requires an array",
          ),
        );
        yield* check(
          validate(
            ctx,
            pointer,
            fields[pointer]?.mode === "replace",
            `${options.merge} requires replace mode`,
          ),
        );
      }
    }
    return fields;
  });
}
function readFile(info: BundleInfo, declaration: FileDeclaration, check: Check) {
  return Effect.gen(function* () {
    const source = path.join(info.directory, declaration.source);
    const ctx = { bundle: info.key, source };
    const parts = declaration.source.split("/");
    for (let index = 1; index < parts.length; index++) {
      yield* directory({ ...ctx, source: path.join(info.directory, ...parts.slice(0, index)) });
    }
    const content = yield* readText(ctx);
    const common = {
      ...(declaration.when === undefined ? {} : { when: declaration.when }),
      ...(declaration.unlessSelected === undefined
        ? {}
        : { unlessSelected: declaration.unlessSelected }),
      ...(declaration.ifExists === true ? { ifExists: true } : {}),
      ...(declaration.unlessExists === undefined ? {} : { unlessExists: declaration.unlessExists }),
      path: declaration.target,
      source,
      content,
      executable: declaration.executable ?? false,
      operation: declaration.operation,
    };
    if (declaration.format === undefined) {
      return { ...common, fields: {}, format: "text" as const };
    }
    const value = yield* json(ctx, content, declaration.format === "jsonc");
    const fields = yield* checkComposition(ctx, declaration, value, check);
    return { ...common, fields, format: declaration.format, value };
  });
}
type Input = NonNullable<BundleInfo["declaration"]["inputs"]>[number];
type FieldInput = {
  id: string;
  destination: NonNullable<Extract<Input, { destination?: unknown }>["destination"]>;
};
function checkDestination(info: BundleInfo, files: readonly NativeFile[], input: FieldInput) {
  return Effect.gen(function* () {
    const ctx = { bundle: info.key, source: info.source };
    const field = `inputs.${input.id}.destination`;
    const destination = input.destination;
    const file = files.find((candidate) => candidate.path === destination.file);
    if (file === undefined || file.format === "text") {
      return yield* validate(
        ctx,
        field,
        false,
        `Expected this bundle's JSON/JSONC file: ${destination.file}`,
      );
    }
    let value: JsonValue | undefined = file.value;
    for (const key of destination.field) {
      yield* validate(
        ctx,
        field,
        value !== null &&
          typeof value === "object" &&
          (Array.isArray(value) ? typeof key === "number" : typeof key === "string") &&
          Object.hasOwn(value, key),
        `Destination field ${canonical(destination.field)} must exist with object keys/array indexes in ${file.source}`,
      );
      if (isArray(value) && typeof key === "number") {
        value = value[key];
      } else if (isObject(value) && typeof key === "string") {
        value = value[key];
      }
    }
    return undefined;
  });
}
function readGuide(
  info: BundleInfo,
  guide: NonNullable<BundleInfo["declaration"]["guides"]>[number],
  check: Check,
) {
  return Effect.gen(function* () {
    const ctx = { bundle: info.key, source: info.source };
    yield* checkPath(ctx, "guides.source", guide.source);
    yield* validate(
      ctx,
      "guides.source",
      /^guides\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(guide.source),
      "Expected guides/<lowercase-hyphenated-name>.md",
    );
    const target = `.buttons/guides/${info.repository}/${info.id}/${guide.source.slice("guides/".length)}`;
    const file = yield* readFile(info, { ...guide, target, operation: "replace" }, check);
    const guideTitle = /^#[ \t]+(.+)/.exec(file.content.trimStart())?.[1]?.trim() ?? "";
    yield* validate(
      ctx,
      guide.source,
      guideTitle.length > 0 && !guideTitle.includes("@@"),
      "Start the guide with a static # Title",
    );
    return { ...file, guideTitle };
  });
}
function readGuides(info: BundleInfo, check: Check) {
  return Effect.gen(function* () {
    const guides = info.declaration.guides ?? [];
    yield* check(
      unique(
        { bundle: info.key, source: info.source },
        "guides.source",
        guides.map((guide) => guide.source),
      ),
    );
    const files: NativeFile[] = [];
    for (const guide of guides) {
      const file = yield* check(readGuide(info, guide, check));
      if (file !== undefined) {
        files.push(file);
      }
    }
    return files;
  });
}
/** Load explicitly declared UTF-8 contributions and validate their input destinations. */
export function nativeFiles(
  info: BundleInfo,
  declarations: readonly FileDeclaration[],
  inputs: readonly Input[],
  check: Check,
): Effect.Effect<LoadedBundle, BundleError> {
  return Effect.gen(function* () {
    const files: NativeFile[] = [];
    for (const declaration of declarations) {
      const file = yield* check(readFile(info, declaration, check));
      if (file !== undefined) {
        files.push(file);
      }
    }
    files.push(...(yield* readGuides(info, check)));
    const destinations: FieldInput[] = [];
    for (const item of inputs) {
      if (!("destination" in item)) {
        continue;
      }
      const input = { id: item.id, destination: item.destination };
      const target = input.destination.file;
      const declared = (info.declaration.files ?? []).filter(
        (file) => file.target.toLowerCase() === target.toLowerCase(),
      );
      // A rejected or ambiguous contribution cannot be used to check its input destination.
      if (
        declared.length > 1 ||
        (declared[0]?.target === target && !files.some((file) => file.path === target))
      ) {
        continue;
      }
      const valid = yield* check(checkDestination(info, files, input).pipe(Effect.as(true)));
      if (valid === undefined) {
        continue;
      }
      for (const other of destinations) {
        const a = input.destination;
        const b = other.destination;
        const overlaps =
          a.file === b.file &&
          a.field
            .slice(0, Math.min(a.field.length, b.field.length))
            .every((key, i) => key === b.field[i]);
        yield* check(
          validate(
            { bundle: info.key, source: info.source },
            `inputs.${input.id}.destination`,
            !overlaps,
            `Overlapping input destinations: ${other.id} and ${input.id}`,
          ),
        );
      }
      destinations.push(input);
    }
    return { ...info, files };
  });
}

export const selectionReference = /@@([a-z0-9-]+)\|selected@@/g;
export const reference = /@@([a-z0-9-]+):([a-z0-9-]+)(\|json|\|regex)?@@/g;

type Segment = Edit & { readonly command?: boolean };
/** Validation and binding must see the same strings, including JSON escapes but not keys or comments. */
export function segments(file: NativeFile): Segment[] {
  if (file.format === "text") {
    return [{ offset: 0, length: file.content.length, content: file.content }];
  }
  const result: Segment[] = [];
  visitJson(file.content, {
    onLiteralValue: (value: unknown, offset, length, ...[, , pathOf]) => {
      if (typeof value === "string" && value.includes("@@")) {
        const pointer = pathOf()
          .map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`)
          .join("");
        result.push({
          offset,
          length,
          content: value,
          command: file.fields[pointer]?.merge === "command-chain",
        });
      }
    },
  });
  return result;
}
