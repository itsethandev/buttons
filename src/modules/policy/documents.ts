import type { JsonValue } from "./lib/bundle-types.ts";

/** JSON/JSONC documents and target-relative paths shared by policy consumers. */
export { json, compare } from "./lib/bundle-io.ts";

export type JsonObject = { readonly [key: string]: JsonValue };
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const isArray = (value: JsonValue | undefined): value is readonly JsonValue[] =>
  Array.isArray(value);
export const canonical = (value: JsonValue): string => JSON.stringify(ordered(value));
function ordered(value: JsonValue): JsonValue {
  if (isArray(value)) {
    return value.map(ordered);
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => {
          if (a === b) {
            return 0;
          }
          return a < b ? -1 : 1;
        })
        .map(([key, entry]) => [key, ordered(entry)]),
    );
  }
  return value;
}
export const jsonContent = (value: JsonValue): string =>
  `${JSON.stringify(ordered(value), null, 2)}\n`;

/** Only plain invocations. Quoting, expansion and control flow require a shell-specific parser. */
export function commandSteps(value: JsonValue | undefined): string[] | undefined {
  if (typeof value !== "string" || /[\r\n]/.test(value)) {
    return undefined;
  }
  const steps = value.split("&&").map((step) => step.trim());
  return steps.every(
    (step) =>
      /^[a-zA-Z0-9_./:@+-]+(?:[ \t]+[a-zA-Z0-9_./:@+=-]+)*$/.test(step) &&
      !/^(?:cd|exit|exec|return|set|export|source|\.)(?:\s|$)/i.test(step),
  )
    ? steps
    : undefined;
}

export const pointerKeys = (at: string): string[] =>
  at
    .slice(1)
    .split("/")
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
export function fieldAt(value: JsonValue, at: string): JsonValue | undefined {
  let result = value;
  for (const key of pointerKeys(at)) {
    let next: JsonValue | undefined;
    if (isObject(result) && Object.hasOwn(result, key)) {
      next = result[key];
    } else if (isArray(result) && /^(0|[1-9][0-9]*)$/.test(key)) {
      next = result[Number(key)];
    }
    if (next === undefined) {
      return undefined;
    }
    result = next;
  }
  return result;
}
