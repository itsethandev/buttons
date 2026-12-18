import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { applyEdits, modify, parse } from "jsonc-parser";

import { safePath } from "../../../portable-path.ts";
import { commandSteps, fieldAt, pointerKeys } from "../documents.ts";
import { BundleError } from "./bundle-errors.ts";
import { compare } from "./bundle-io.ts";
import { selectionReference, reference, segments } from "./bundle-native.ts";
import type {
  Condition,
  Predicate,
  BundleDeclaration,
  LoadedBundle,
  LoadedPolicy,
  NativeFile,
} from "./bundle-types.ts";
import {
  Answers,
  validateSources,
  qualifiedAnswers,
  Answer,
  type SavedIntent,
} from "./selections.ts";

type InputDeclaration = NonNullable<BundleDeclaration["inputs"]>[number];
export interface DeclaredInput {
  readonly bundle: string;
  readonly source: string;
  readonly input: InputDeclaration;
  /** Presentation-only suggestion. resolveInputs never accepts this implicitly. */
  readonly initialValue?: Answer;
}
export interface ResolvedInputs {
  /** Bound native fragments, ready for composition; original policy is untouched. */
  readonly policy: LoadedPolicy;
  readonly intent: SavedIntent;
}
const answerAt = (answers: Answers | undefined, bundle: string, id: string): Answer | undefined => {
  const values = answers?.[bundle];
  return values !== undefined && Object.hasOwn(values, id) ? values[id] : undefined;
};
const error = (bundle: LoadedBundle, field: string, detail: string) =>
  new BundleError({
    bundle: bundle.key,
    source: bundle.source,
    field,
    detail,
  });
const check = (bundle: LoadedBundle, field: string, valid: boolean, detail: string) =>
  valid ? Effect.void : Effect.fail(error(bundle, field, detail));

function validateAnswer(
  bundle: LoadedBundle,
  input: InputDeclaration,
  value: Answer,
  field: string,
) {
  return Effect.gen(function* () {
    if (input.type === "multiselect") {
      yield* check(
        bundle,
        field,
        Array.isArray(value) &&
          (input.allowEmpty === true || value.length > 0) &&
          new Set(value).size === value.length &&
          value.every((entry: string) => input.options.includes(entry)),
        `Input ${input.id} requires unique selections from: ${input.options.join(", ")}`,
      );
      return;
    }
    if (input.type === "choice") {
      yield* check(
        bundle,
        field,
        typeof value === "string" && input.options.includes(value),
        `Input ${input.id} requires one of: ${input.options.join(", ")}`,
      );
      return;
    }
    yield* check(
      bundle,
      field,
      typeof value === (input.type === "path" ? "string" : input.type) &&
        (typeof value !== "number" || Number.isFinite(value)),
      `Input ${input.id} requires ${input.type}`,
    );
    if (input.type === "path") {
      yield* check(
        bundle,
        field,
        typeof value === "string" && safePath(value),
        `Input ${input.id} requires a safe target-package-relative POSIX path; existence is not required`,
      );
    }
  });
}

function suggestion(
  bundle: LoadedBundle,
  input: InputDeclaration,
  saved: Answer | undefined,
  suggest?: (input: InputDeclaration) => Effect.Effect<unknown>,
) {
  return Effect.gen(function* () {
    const valid = (value: Answer) =>
      Effect.isSuccess(validateAnswer(bundle, input, value, "suggestion"));
    if (saved !== undefined && (yield* valid(saved))) {
      return saved;
    }
    if (suggest !== undefined && input.suggestFrom !== undefined) {
      const candidate = yield* suggest(input);
      if (Schema.is(Answer)(candidate) && (yield* valid(candidate))) {
        return candidate;
      }
    }
    return input.default;
  });
}
/** Enumerate selected bundles and dependencies; defaults and saved values are suggestions only. */
export function enumerateInputs(
  policy: LoadedPolicy,
  previous?: SavedIntent,
  suggest?: (input: InputDeclaration) => Effect.Effect<unknown>,
): Effect.Effect<readonly DeclaredInput[], BundleError> {
  return Effect.gen(function* () {
    const result: DeclaredInput[] = [];
    for (const bundle of policy.bundles) {
      const inputs = bundle.declaration.inputs ?? [];
      for (const input of inputs) {
        const saved = answerAt(
          previous === undefined ? undefined : qualifiedAnswers(previous.sources),
          bundle.key,
          input.id,
        );
        const initialValue = yield* suggestion(bundle, input, saved, suggest);
        result.push({
          bundle: bundle.key,
          source: bundle.source,
          input,
          ...(initialValue === undefined ? {} : { initialValue }),
        });
      }
    }
    return result;
  });
}

function selected(policy: LoadedPolicy, key: string, id: string) {
  return policy.bundles.some((bundle) => bundle.key === `${key.split(":")[0] ?? ""}:${id}`);
}
export function enabled(
  bundle: string,
  when: Condition | undefined,
  answers: Answers,
  policy: LoadedPolicy,
): boolean {
  if (when === undefined) {
    return true;
  }
  function test(condition: Predicate) {
    if ("selected" in condition) {
      return selected(policy, bundle, condition.selected);
    }
    if ("notSelected" in condition) {
      return !selected(policy, bundle, condition.notSelected);
    }
    const [owner, id] = condition.input.includes(":")
      ? condition.input.split(":")
      : [undefined, condition.input];
    const key = owner === undefined ? bundle : `${bundle.slice(0, bundle.indexOf(":"))}:${owner}`;
    const value = answerAt(answers, key, id ?? "");
    return "contains" in condition
      ? typeof value === "object" && value.includes(condition.contains)
      : value === condition.equals;
  }

  if ("all" in when) {
    return when.all.every(test);
  }
  if ("any" in when) {
    return when.any.some(test);
  }
  return test(when);
}
/** Require explicit typed answers for exactly the selected declarations; return content without writing. */
export function resolveInputs(
  policy: LoadedPolicy,
  supplied: unknown,
): Effect.Effect<ResolvedInputs, BundleError> {
  return Effect.gen(function* () {
    const ctx = { bundle: "inputs", source: policy.root, field: "answers" };
    const answers = yield* Schema.decodeUnknownEffect(Answers, {
      onExcessProperty: "error",
      errors: "all",
    })(supplied).pipe(
      Effect.mapError((cause) => new BundleError({ ...ctx, detail: cause.message })),
    );
    const declared = (yield* enumerateInputs(policy)).filter(({ bundle, input }) =>
      enabled(bundle, input.when, answers, policy),
    );
    yield* validateSuppliedAnswers(policy, answers, declared);
    const bundles = yield* Effect.forEach(policy.bundles, (bundle) =>
      bindBundle(bundle, answers, policy),
    );
    // Rebuild the answer map from declarations: no empty namespaces or stale input history.
    const intendedAnswers: Record<string, Record<string, Answer>> = {};
    for (const { bundle, input } of declared) {
      const answer = answerAt(answers, bundle, input.id);
      assert(answer !== undefined);
      (intendedAnswers[bundle] ??= {})[input.id] = answer;
    }
    const intent: SavedIntent = {
      schemaVersion: 2,
      sources: policy.sources
        .toSorted((a, b) => compare(a.repository, b.repository))
        .map((source) => ({
          repository: source.repository,
          commit: source.commit,
          bundles: source.bundles,
          answers: Object.fromEntries(
            Object.entries(intendedAnswers)
              .filter(([key]) => key.startsWith(`${source.repository}:`))
              .map(([key, values]) => [key.slice(source.repository.length + 1), values]),
          ),
        })),
    };
    yield* validateSources(intent.sources);
    return {
      policy: { ...policy, bundles },
      intent,
    };
  });
}

function validateSuppliedAnswers(
  policy: LoadedPolicy,
  answers: Answers,
  declared: readonly DeclaredInput[],
) {
  return Effect.gen(function* () {
    const ctx = { bundle: "inputs", source: policy.root, field: "answers" };
    for (const [key, values] of Object.entries(answers)) {
      for (const id of Object.keys(values)) {
        if (!declared.some((entry) => entry.bundle === key && entry.input.id === id)) {
          return yield* new BundleError({
            ...ctx,
            field: `answers.${key}.${id}`,
            detail:
              "Answer is not declared by a selected bundle; discard deselected/retired answers before resolving",
          });
        }
      }
      if (!policy.bundles.some((bundle) => bundle.key === key)) {
        return yield* new BundleError({
          ...ctx,
          field: `answers.${key}`,
          detail: "Answer namespace is not selected",
        });
      }
    }
    for (const entry of declared) {
      const bundle = policy.bundles.find((candidate) => candidate.key === entry.bundle);
      assert(bundle !== undefined);
      const value = answerAt(answers, entry.bundle, entry.input.id);
      if (value === undefined) {
        return yield* error(
          bundle,
          `answers.${entry.bundle}.${entry.input.id}`,
          "Missing explicit answer; supply this input even when a saved value/default exists",
        );
      }
      yield* validateAnswer(
        bundle,
        entry.input,
        value,
        `answers.${entry.bundle}.${entry.input.id}`,
      );
    }
    return undefined;
  });
}

function bindFile(
  file: NativeFile,
  bundle: LoadedBundle,
  answers: Answers,
  policy: LoadedPolicy,
): NativeFile {
  const get = (_token: string, owner: string, id: string) => {
    const value = answerAt(answers, `${bundle.repository}:${owner}`, id);
    if (value === undefined) {
      throw new Error(`Missing active input ${owner}:${id}`);
    }
    return value;
  };
  const expand = (text: string) =>
    text.replaceAll(
      reference,
      (token: string, owner: string, id: string, encoding: string | undefined) => {
        const value = get(token, owner, id);
        if (encoding === "|regex") {
          return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        }
        return encoding === undefined ? String(value) : JSON.stringify(value);
      },
    );
  const path = expand(file.path);
  if (!safePath(path) || path.toLowerCase() === ".buttons.json") {
    throw new Error(`Unsafe target: ${path}`);
  }
  if (file.format === "text") {
    return {
      ...file,
      path,
      content: expand(
        file.content.replaceAll(selectionReference, (_token: string, id: string) =>
          String(selected(policy, bundle.key, id)),
        ),
      ),
    };
  }
  let content = file.content;
  const omitted = Object.entries(file.fields)
    .filter(([, field]) => !enabled(bundle.key, field.when, answers, policy))
    .map(([at]) => at);
  const fields = Object.fromEntries(
    Object.entries(file.fields).filter(
      ([at]) => !omitted.some((parent) => at === parent || at.startsWith(`${parent}/`)),
    ),
  );
  for (const at of omitted) {
    content = applyEdits(content, modify(content, pointerKeys(at), undefined, {}));
  }
  for (const [at, { stepWhen }] of Object.entries(fields)) {
    if (stepWhen === undefined) {
      continue;
    }
    const steps = commandSteps(fieldAt(file.value, at));
    assert(steps !== undefined);
    const active = steps.filter((step) => enabled(bundle.key, stepWhen[step], answers, policy));
    if (active.length === 0) {
      delete fields[at];
    }
    content = applyEdits(
      content,
      modify(content, pointerKeys(at), active.length === 0 ? undefined : active.join(" && "), {}),
    );
  }
  const edits = segments({ ...file, content }).map((segment) => {
    const [match] = segment.content.matchAll(reference);
    const value =
      match?.[0] === segment.content && match[3] === undefined
        ? get(match[0], match[1] ?? "", match[2] ?? "")
        : expand(segment.content);
    return { offset: segment.offset, length: segment.length, content: JSON.stringify(value) };
  });
  content = applyEdits(content, edits);
  for (const input of bundle.declaration.inputs ?? []) {
    if (
      "destination" in input &&
      input.destination.file === file.path &&
      enabled(bundle.key, input.when, answers, policy)
    ) {
      content = applyEdits(
        content,
        modify(content, [...input.destination.field], answerAt(answers, bundle.key, input.id), {}),
      );
    }
  }
  if (content === file.content) {
    return { ...file, path, fields };
  }
  const parsed: unknown = parse(content);
  return { ...file, path, fields, content, value: Schema.decodeUnknownSync(Schema.Json)(parsed) };
}
function bindBundle(bundle: LoadedBundle, answers: Answers, policy: LoadedPolicy) {
  return Effect.try({
    try: () => {
      const files = bundle.files.flatMap((file) => {
        const declaration = bundle.declaration.files?.find((item) => item.target === file.path);
        if (
          !enabled(bundle.key, declaration?.when, answers, policy) ||
          policy.bundles.some(
            (other) =>
              other.repository === bundle.repository && other.id === declaration?.unlessSelected,
          )
        ) {
          return [];
        }
        return [bindFile(file, bundle, answers, policy)];
      });
      if (new Set(files.map((file) => file.path)).size !== files.length) {
        throw new Error("Duplicate resolved file target");
      }
      const notes = (bundle.declaration.notes ?? []).filter((note) =>
        enabled(bundle.key, note.when, answers, policy),
      );
      return { ...bundle, files, declaration: { ...bundle.declaration, notes } };
    },
    catch: (cause) =>
      error(bundle, "inputs.destination", cause instanceof Error ? cause.message : String(cause)),
  });
}
