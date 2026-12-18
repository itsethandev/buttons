import { Schema } from "effect";

import type { SourceRevision } from "../../sources/index.ts";

const Text = Schema.String.check(
  Schema.makeFilter((value) => value.trim().length > 0 || "Must not be blank"),
);
const InputValue = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);
const Selected = Schema.Struct({ selected: Text });
const Predicate = Schema.Union([
  Selected,
  Schema.Struct({ notSelected: Text }),
  Schema.Struct({ input: Text, equals: InputValue }),
  Schema.Struct({ input: Text, contains: Text }),
]);
export type Predicate = typeof Predicate.Type;
const When = Schema.Union([
  Predicate,
  Schema.Struct({ all: Schema.NonEmptyArray(Predicate) }),
  Schema.Struct({ any: Schema.NonEmptyArray(Predicate) }),
]);
export type Condition = typeof When.Type;
const Lookup = Schema.Struct({
  file: Text,
  field: Text,
  format: Schema.Literals(["json", "jsonc"]),
});
const commonInput = {
  id: Text,
  prompt: Text,
  when: Schema.optionalKey(When),
  suggestFrom: Schema.optionalKey(
    Schema.Struct({ ...Lookup.fields, ifPresent: Schema.optionalKey(InputValue) }),
  ),
  skipIfPresent: Schema.optionalKey(Lookup),
};
const FieldMode = Schema.Literals(["seed", "replace"]);
const FieldDeclaration = Schema.Struct({
  when: Schema.optionalKey(When),
  stepWhen: Schema.optionalKey(Schema.Record(Text, When)),
  mode: Schema.optionalKey(FieldMode),
  merge: Schema.optionalKey(Schema.Literals(["append-unique", "command-chain"])),
  replaces: Schema.optionalKey(Text),
});
export const FileDeclaration = Schema.Struct({
  when: Schema.optionalKey(When),
  ifExists: Schema.optionalKey(Schema.Boolean),
  unlessExists: Schema.optionalKey(Text),
  unlessSelected: Schema.optionalKey(Text),
  source: Text,
  target: Text,
  operation: Schema.Literals(["seed", "compose", "replace"]),
  format: Schema.optionalKey(Schema.Literals(["json", "jsonc"])),
  defaultMode: Schema.optionalKey(FieldMode),
  fields: Schema.optionalKey(Schema.Record(Schema.String, FieldDeclaration)),
  executable: Schema.optionalKey(Schema.Boolean),
});
export type FileDeclaration = typeof FileDeclaration.Type;
export const BundleDeclaration = Schema.Struct({
  name: Text,
  description: Text,
  notes: Schema.optionalKey(
    Schema.Array(Schema.Struct({ message: Text, when: Schema.optionalKey(When) })),
  ),
  note: Schema.optionalKey(Text),
  requires: Schema.optionalKey(Schema.Array(Text)),
  hidden: Schema.optionalKey(Schema.Boolean),
  activateWhen: Schema.optionalKey(Schema.Struct({ all: Schema.NonEmptyArray(Selected) })),
  guides: Schema.optionalKey(
    Schema.Array(Schema.Struct({ source: Text, when: Schema.optionalKey(When) })),
  ),
  files: Schema.optionalKey(Schema.Array(FileDeclaration)),
  inputs: Schema.optionalKey(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          ...commonInput,
          type: Schema.Literal("multiselect"),
          options: Schema.NonEmptyArray(Text),
          allowEmpty: Schema.optionalKey(Schema.Boolean),
          default: Schema.optionalKey(Schema.Array(Text)),
        }),
        Schema.Struct({
          ...commonInput,
          type: Schema.Literal("choice"),
          options: Schema.NonEmptyArray(Text),
          default: Schema.optionalKey(Text),
        }),
        Schema.Struct({
          ...commonInput,
          type: Schema.Literals(["string", "number", "boolean", "path"]),
          default: Schema.optionalKey(InputValue),
          destination: Schema.optionalKey(
            Schema.Struct({
              file: Text,
              field: Schema.Array(
                Schema.Union([
                  Text,
                  Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
                ]),
              ),
            }),
          ),
        }),
      ]),
    ),
  ),
});
export type BundleDeclaration = typeof BundleDeclaration.Type;
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export interface PolicySource extends SourceRevision {
  readonly root: string;
  readonly bundles: readonly string[];
}
export interface BundleInfo {
  readonly id: string;
  readonly key: string;
  readonly repository: string;
  readonly directory: string;
  readonly source: string;
  readonly declaration: BundleDeclaration;
}
export interface PolicyCatalog {
  readonly root: string;
  readonly bundles: readonly BundleInfo[];
}
export type PolicySelections = readonly string[];
export type NativeFile = {
  readonly guideTitle?: string;
  readonly when?: Condition;
  readonly unlessSelected?: string;
  readonly ifExists?: boolean;
  readonly unlessExists?: string;
  readonly path: string;
  readonly source: string;
  readonly content: string;
  readonly executable: boolean;
  readonly operation: "seed" | "compose" | "replace";
  readonly fields: Readonly<
    Record<string, typeof FieldDeclaration.Type & { readonly mode: "seed" | "replace" }>
  >;
} & (
  | { readonly format: "json" | "jsonc"; readonly value: JsonValue }
  | { readonly format: "text" }
);
export interface LoadedBundle extends BundleInfo {
  readonly files: readonly NativeFile[];
}
export interface LoadedPolicy {
  readonly root: string;
  readonly sources: readonly PolicySource[];
  readonly bundles: readonly LoadedBundle[];
}
