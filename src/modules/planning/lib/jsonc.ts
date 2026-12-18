import assert from "node:assert/strict";

import { applyEdits, createScanner, parseTree, type Edit, type Node } from "jsonc-parser";

import { canonical, isObject, isArray, type JsonObject } from "../../policy/documents.ts";
import type { JsonValue } from "../../policy/index.ts";

const end = (node: Node) => node.offset + node.length;
/** Edit only changed values and separators. Comments belong to the project. */
export function editJsonc(text: string, original: JsonValue, output: JsonValue): string {
  const root = parseTree(text, [], { allowTrailingComma: true });
  assert(root !== undefined);
  const edits: Edit[] = [];
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";

  function visit(node: Node, before: JsonValue, after: JsonValue) {
    if (canonical(before) === canonical(after)) {
      return;
    }
    const line = text.slice(text.lastIndexOf("\n", node.offset) + 1, node.offset);
    const prefix = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (isObject(before) && isObject(after)) {
      editChildren(node, before, after, prefix);
      return;
    }
    if (isArray(before) && isArray(after)) {
      editChildren(
        node,
        Object.fromEntries(before.entries()),
        Object.fromEntries(after.entries()),
        prefix,
      );
      return;
    }
    edits.push({ offset: node.offset, length: node.length, content: encode(after, prefix) });
  }
  const encode = (value: JsonValue, padding: string) =>
    JSON.stringify(value, null, indent).replaceAll("\n", () => newline + padding);
  const scanner = createScanner(text, true);
  function commaAfter(node: Node) {
    scanner.setPosition(end(node));
    scanner.scan();
    return text[scanner.getTokenOffset()] === "," ? scanner.getTokenOffset() : undefined;
  }
  function editChildren(node: Node, before: JsonObject, after: JsonObject, prefix: string) {
    const children = node.children ?? [];
    let last: Node | undefined;
    for (const [index, property] of children.entries()) {
      const key: unknown = node.type === "array" ? String(index) : property.children?.[0]?.value;
      const child = node.type === "array" ? property : property.children?.[1];
      assert(typeof key === "string" && child !== undefined && before[key] !== undefined);
      if (Object.hasOwn(after, key) && after[key] !== undefined) {
        visit(child, before[key], after[key]);
        last = property;
        continue;
      }
      edits.push({ offset: property.offset, length: property.length, content: "" });
      const comma = commaAfter(property);
      if (comma !== undefined) {
        edits.push({ offset: comma, length: 1, content: "" });
      }
    }
    append(
      node,
      prefix,
      last,
      Object.entries(after).filter(([key]) => !Object.hasOwn(before, key)),
    );
  }
  function append(
    node: Node,
    prefix: string,
    last: Node | undefined,
    additions: [string, JsonValue][],
  ) {
    if (additions.length === 0) {
      return;
    }
    const multiline = text.slice(node.offset, end(node)).includes("\n");
    const padding = prefix + indent;
    const separator = multiline ? newline + padding : " ";
    const entries = additions.map(([key, value]) =>
      node.type === "array"
        ? encode(value, padding)
        : `${JSON.stringify(key)}: ${encode(value, padding)}`,
    );
    const offset = end(node) - 1;
    const trailing = last !== undefined && commaAfter(last) !== undefined;
    if (last !== undefined && !trailing) {
      edits.push({ offset: end(last), length: 0, content: "," });
    }
    const start =
      multiline && text.slice(0, offset).endsWith(newline + prefix) ? indent : separator;
    edits.push({
      offset,
      length: 0,
      content:
        start +
        entries.join(`,${separator}`) +
        (trailing ? "," : "") +
        (multiline ? newline + prefix : " "),
    });
  }
  visit(root, original, output);
  return applyEdits(text, edits);
}
