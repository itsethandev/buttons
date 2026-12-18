import assert from "node:assert/strict";

import { canonical, commandSteps, isArray } from "../../policy/documents.ts";
import type { JsonValue, NativeFile, Ownership } from "../../policy/index.ts";
import { conflict } from "./plan-errors.ts";

type Strategy = NonNullable<NativeFile["fields"][string]["merge"]>;
function items(
  value: JsonValue,
  strategy: Strategy,
  source: string,
  at: string,
): readonly JsonValue[] {
  if (strategy === "append-unique") {
    return isArray(value)
      ? value
      : conflict(source, at, "Cannot append items to a non-array project value");
  }
  if (value === "") {
    return [];
  }
  return commandSteps(value) ?? conflict(source, at, "Expected simple commands separated by &&");
}
function render(values: readonly JsonValue[], strategy: Strategy) {
  if (strategy === "append-unique") {
    return values;
  }
  assert(values.every((value) => typeof value === "string"));
  return values.join(" && ");
}
export function append(
  target: JsonValue | undefined,
  selected: JsonValue,
  { source, fields }: MergeContext,
  at: string,
): { value: JsonValue; added: number[] } {
  const strategy = fields[at]?.merge;
  assert(strategy !== undefined);
  const existing = target === undefined ? [] : items(target, strategy, source, at);
  const required = items(selected, strategy, source, at);
  const keys = new Set(existing.map(canonical));
  const added: number[] = [];
  const missing = required.filter((item, index) => {
    const key = canonical(item);
    if (keys.has(key)) {
      return false;
    }
    added.push(index);
    keys.add(key);
    return true;
  });
  const result = [...existing, ...missing];
  if (strategy === "command-chain") {
    let position = -1;
    for (const command of required) {
      const index = result.indexOf(command);
      if (index <= position) {
        conflict(source, at, "Conflicting command order or repeated step");
      }
      position = index;
    }
  }
  return {
    value: added.length === 0 && target !== undefined ? target : render(result, strategy),
    added,
  };
}
export interface MergeContext {
  readonly fields: NativeFile["fields"];
  readonly source: string;
}
export function withdraw(
  target: JsonValue,
  prior: JsonValue,
  { source, strategy, owned }: { source: string; strategy: Strategy; owned: Ownership | undefined },
  at: string,
): JsonValue | undefined {
  if (owned === undefined) {
    return target;
  }
  const values = items(target, strategy, source, at);
  const declared = items(prior, strategy, source, at);
  const keys = new Set(
    owned.items?.map((index) => {
      const item = declared[index];
      if (item === undefined) {
        return conflict(source, at, "Ownership does not match pinned contributions");
      }
      return canonical(item);
    }),
  );
  const removed = new Set<string>();
  const remaining = values.filter((value) => {
    const key = canonical(value);
    if (!keys.has(key)) {
      return true;
    }
    if (removed.has(key)) {
      conflict(source, at, "Ambiguous duplicate of managed item");
    }
    removed.add(key);
    return false;
  });
  return remaining.length === 0 && owned.created ? undefined : render(remaining, strategy);
}
