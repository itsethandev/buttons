import {
  canonical,
  pointerKeys,
  fieldAt,
  isArray,
  isObject,
  type JsonObject,
} from "../../policy/documents.ts";
import type { JsonValue, NativeFile, Ownership } from "../../policy/index.ts";
import { conflict } from "./plan-errors.ts";
import { append, withdraw, type MergeContext } from "./sequences.ts";

const pointer = (parent: string, key: string) =>
  `${parent}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
export function field(value: JsonValue, at: string, source: string): JsonValue {
  const result = fieldAt(value, at);
  if (result === undefined) {
    return conflict(
      source,
      at,
      "Replacement field must exist and use object keys or array indexes",
    );
  }
  return result;
}
export function setField(
  value: JsonValue,
  at: string,
  replacement: JsonValue,
  source: string,
): JsonValue {
  const set = (node: JsonValue, remaining: readonly string[]): JsonValue => {
    const [key, ...rest] = remaining;
    if (isArray(node) && key !== undefined && /^(0|[1-9][0-9]*)$/.test(key)) {
      const index = Number(key);
      const child = node[index];
      if (child === undefined) {
        return conflict(source, at, "Missing replacement field");
      }
      const changed = rest.length === 0 ? replacement : set(child, rest);
      return node.map((entry, position) => (position === index ? changed : entry));
    }
    if (
      !isObject(node) ||
      key === undefined ||
      !Object.hasOwn(node, key) ||
      node[key] === undefined
    ) {
      return conflict(source, at, "Missing replacement field");
    }
    return { ...node, [key]: rest.length === 0 ? replacement : set(node[key], rest) };
  };
  return set(value, pointerKeys(at));
}
export interface OwnershipChanges {
  readonly previous: Readonly<Record<string, Ownership>>;
  readonly next: Record<string, Ownership>;
}
/** Items an unfinished application may have added. They were absent when it was planned. */
export interface Attempt {
  readonly file: NativeFile;
  readonly ownership: Readonly<Record<string, Ownership>>;
}
const indexed = (
  value: JsonValue,
  fields: NativeFile["fields"],
  at: string,
): readonly JsonValue[] | undefined =>
  isArray(value) && Object.hasOwn(fields, `${at}/0`) ? value : undefined;
function mergePositions(
  a: readonly JsonValue[],
  b: readonly JsonValue[],
  context: MergeContext,
  at: string,
): JsonValue {
  if (a.length !== b.length) {
    return conflict(context.source, at, "Incompatible fixed-position array lengths");
  }
  return a.map((value, index) => {
    const other = b[index];
    return other === undefined
      ? conflict(context.source, at, "Missing array position")
      : merge(value, other, context, `${at}/${index}`);
  });
}
export function merge(a: JsonValue, b: JsonValue, context: MergeContext, at = ""): JsonValue {
  if (isObject(a) && isObject(b)) {
    const result: Record<string, JsonValue> = { ...a };
    for (const [key, value] of Object.entries(b)) {
      const previous = Object.hasOwn(a, key) ? a[key] : undefined;
      result[key] =
        previous === undefined ? value : merge(previous, value, context, pointer(at, key));
    }
    return result;
  }
  const strategy = context.fields[at]?.merge;
  if (strategy !== undefined) {
    return append(a, b, context, at).value;
  }
  const positions = indexed(a, context.fields, at);
  if (positions !== undefined && isArray(b)) {
    return mergePositions(positions, b, context, at);
  }
  if (canonical(a) === canonical(b)) {
    return a;
  }
  return conflict(
    context.source,
    at.length === 0 ? "$" : at,
    "Incompatible contributions; no selection-order winner",
  );
}
/** Remove only declared leaves/items, without retaining an output baseline. */
interface Cleanup {
  readonly ownership: OwnershipChanges;
  readonly prior: NativeFile;
  readonly current: NativeFile | undefined;
  /** An unfinished application may not have replaced a field, so its value may be the project's. */
  readonly itemsOnly?: boolean;
}
function subtractObject(target: JsonObject, prior: JsonObject, context: Cleanup, at: string) {
  const result: Record<string, JsonValue> = { ...target };

  for (const [key, value] of Object.entries(prior)) {
    const current = Object.hasOwn(result, key) ? result[key] : undefined;
    if (current === undefined) {
      continue;
    }
    const next = subtract(current, value, context, pointer(at, key));
    if (next === undefined) {
      delete result[key];
    } else {
      result[key] = next;
    }
  }
  return Object.keys(result).length === 0 && context.ownership.previous[at]?.created
    ? undefined
    : result;
}
function handedOff(current: NativeFile | undefined, prior: JsonValue, at: string) {
  if (current === undefined || current.format === "text" || current.fields[at]?.mode !== "seed") {
    return false;
  }
  const selected = fieldAt(current.value, at);
  return (
    selected !== undefined &&
    !(isObject(selected) && isObject(prior)) &&
    !(indexed(selected, current.fields, at) !== undefined && isArray(prior))
  );
}
function subtract(
  target: JsonValue,
  prior: JsonValue,
  context: Cleanup,
  at = "",
): JsonValue | undefined {
  if (handedOff(context.current, prior, at)) {
    return target;
  }
  if (isObject(prior)) {
    return isObject(target) ? subtractObject(target, prior, context, at) : target;
  }
  const positions = indexed(prior, context.prior.fields, at);
  if (positions !== undefined) {
    if (!isArray(target)) {
      return target;
    }
    const remaining = target.map((value, index) => {
      const old = positions[index];
      return old === undefined ? value : subtract(value, old, context, `${at}/${index}`);
    });
    return context.ownership.previous[at]?.created &&
      remaining.every((value) => value === undefined)
      ? undefined
      : target.map((value, index) => {
          const kept = remaining[index];
          return kept === undefined ? value : kept;
        });
  }
  const settings = context.prior.fields[at];
  if (settings?.mode === "seed") {
    return target;
  }
  if (settings?.merge === undefined) {
    return context.itemsOnly === true ? target : undefined;
  }
  return withdraw(
    target,
    prior,
    {
      strategy: settings.merge,
      source: context.prior.source,
      owned: context.ownership.previous[at],
    },
    at,
  );
}
interface Overlay {
  file: NativeFile;
  ownership: OwnershipChanges;
}
function overlayPositions(
  target: JsonValue | undefined,
  selected: readonly JsonValue[],
  context: Overlay,
  at: string,
): JsonValue {
  const result = isArray(target) ? [...target] : [];
  selected.forEach((value, index) => {
    result[index] = overlay(result[index], value, context, `${at}/${index}`);
  });
  return result;
}
function recordContainer(
  { file, ownership }: Overlay,
  at: string,
  target: JsonValue | undefined,
  selected: JsonValue,
) {
  const container =
    isObject(selected) ||
    indexed(selected, file.fields, at) !== undefined ||
    file.fields[at]?.merge !== undefined;
  if (at !== "" && container && (target === undefined || ownership.previous[at]?.created)) {
    ownership.next[at] = { created: true };
  }
}
function overlay(
  target: JsonValue | undefined,
  selected: JsonValue,
  context: Overlay,
  at = "",
): JsonValue {
  const { file, ownership } = context;
  const strategy = file.fields[at]?.merge;
  const positions = indexed(selected, file.fields, at);
  recordContainer(context, at, target, selected);
  if ((target === undefined || isObject(target)) && isObject(selected)) {
    const result: Record<string, JsonValue> = { ...target };
    for (const [key, value] of Object.entries(selected)) {
      const previous = Object.hasOwn(result, key) ? result[key] : undefined;
      result[key] = overlay(previous, value, context, pointer(at, key));
    }
    return result;
  }
  if (positions !== undefined) {
    return overlayPositions(target, positions, context, at);
  }
  if (target !== undefined && file.fields[at]?.mode === "seed") {
    return target;
  }
  if (strategy !== undefined) {
    const { value, added } = append(target, selected, file, at);
    if (added.length > 0) {
      ownership.next[at] = { ...ownership.next[at], items: added };
    }
    return value;
  }
  return selected;
}
function checkStructure(target: JsonValue, selected: JsonValue, file: NativeFile, at = "") {
  const positions = indexed(selected, file.fields, at);
  if (isObject(selected)) {
    if (!isObject(target)) {
      conflict(
        file.source,
        at.length === 0 ? "$" : at,
        "Cannot compose fields into a non-object project value",
      );
    }
    for (const [key, value] of Object.entries(selected)) {
      const existing = Object.hasOwn(target, key) ? target[key] : undefined;
      if (existing !== undefined) {
        checkStructure(existing, value, file, pointer(at, key));
      }
    }
  } else if (positions !== undefined) {
    if (!isArray(target)) {
      conflict(file.source, at, "Cannot compose indexed fields into a non-array project value");
    }
    positions.forEach((value, index) => {
      const existing = target[index];
      if (existing !== undefined) {
        checkStructure(existing, value, file, `${at}/${index}`);
      }
    });
  } else if (file.fields[at]?.merge === "append-unique" && !isArray(target)) {
    conflict(file.source, at, "Cannot append items to a non-array project value");
  }
}
function composing(
  file: NativeFile | undefined,
): file is NativeFile & { readonly format: "json" | "jsonc"; readonly value: JsonValue } {
  return file?.operation === "compose" && file.format !== "text";
}
function withdrawAttempts(
  target: JsonValue,
  attempts: readonly Attempt[],
  current: NativeFile | undefined,
  owned: OwnershipChanges["previous"],
) {
  let remaining = target;
  const previous = { ...owned };
  for (const { file, ownership } of attempts) {
    if (!composing(file)) {
      continue;
    }
    const context = { prior: file, current, ownership: { previous: ownership, next: {} } };
    remaining = subtract(remaining, file.value, { ...context, itemsOnly: true }) ?? {};
    for (const [at, { created }] of Object.entries(ownership)) {
      if (created === true) {
        previous[at] = { ...previous[at], created };
      }
    }
  }
  return { remaining, previous };
}
export function composeTarget(
  target: JsonValue,
  ownership: OwnershipChanges,
  {
    current,
    prior,
    attempts,
  }: {
    readonly current: NativeFile | undefined;
    readonly prior: NativeFile | undefined;
    readonly attempts: readonly Attempt[];
  },
): JsonObject {
  if (!isObject(target)) {
    return conflict(
      current?.source ?? prior?.source ?? "target",
      "$",
      "Compose requires an object target",
    );
  }
  if (composing(current)) {
    checkStructure(target, current.value, current);
  }
  const { remaining, previous } = withdrawAttempts(target, attempts, current, ownership.previous);
  let result = remaining;
  const combined = { previous, next: ownership.next };
  if (composing(prior)) {
    result = subtract(result, prior.value, { prior, current, ownership: combined }) ?? {};
  }
  if (composing(current)) {
    result = overlay(result, current.value, { file: current, ownership: combined });
  }
  if (!isObject(result)) {
    return conflict(current?.source ?? "target", "$", "Compose contributions must be objects");
  }
  return result;
}
