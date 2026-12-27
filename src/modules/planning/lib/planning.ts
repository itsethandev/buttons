import assert from "node:assert/strict";
import { TextDecoder } from "node:util";

import { Effect, Schema } from "effect";

import { canonical, compare, json, jsonContent } from "../../policy/documents.ts";
import {
  encodeSavedIntent,
  selectionFilename,
  type Ownership,
  type JsonValue,
  type ResolvedInputs,
} from "../../policy/index.ts";
import type {
  ChangeKind,
  ChangePlan,
  FileChange,
  FileState,
  PlanOptions,
  TargetSnapshot,
} from "../plan.ts";
import { collectFiles, composeTarget, orderedBundles, type Contribution } from "./composition.ts";
import type { Attempt, OwnershipChanges } from "./json-composition.ts";
import { editJsonc } from "./jsonc.ts";
import { PlanError } from "./plan-errors.ts";
import { readTargetSnapshot } from "./target-snapshot.ts";
const equal = (a: FileState, b: FileState) => JSON.stringify(a) === JSON.stringify(b);
function state(content: string, before: FileState, executable: boolean): FileState {
  let mode = before.kind === "file" ? before.mode : 0o644;
  if (executable) {
    mode = 0o755;
  }
  return { kind: "file", base64: Buffer.from(content).toString("base64"), mode };
}
function decode(
  source: string,
  file: FileState,
  comments: boolean,
): Effect.Effect<JsonValue, PlanError> {
  return Effect.gen(function* () {
    if (file.kind === "absent") {
      return {};
    }
    const content = yield* Effect.try({
      try: () =>
        new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(file.base64, "base64")),
      catch: (cause) => new PlanError({ source, field: "$", detail: String(cause) }),
    });
    return yield* json({ bundle: "target", source }, content, comments).pipe(
      Effect.mapError(
        (cause) => new PlanError({ source, field: cause.field, detail: cause.detail }),
      ),
    );
  });
}
function kind(before: FileState, after: FileState): ChangeKind {
  if (equal(before, after)) {
    return "noop";
  }
  if (before.kind === "absent") {
    return "creation";
  }
  return after.kind === "absent" ? "removal" : "replacement";
}
interface Target {
  readonly relative: string;
  readonly before: FileState;
  readonly current: Contribution | undefined;
  readonly prior: Contribution | undefined;
  readonly attempts: readonly Attempt[];
}
function composeFile(
  { relative, before, current, prior, attempts }: Target,
  ownership: OwnershipChanges,
) {
  return Effect.gen(function* () {
    const format = (current?.file ?? prior?.file ?? attempts[0]?.file)?.format;
    const original = yield* decode(relative, before, format === "jsonc");
    const output = yield* Effect.try({
      try: () =>
        composeTarget(original, ownership, {
          current: current?.file,
          prior: prior?.file,
          attempts,
        }),
      catch: (cause) =>
        Schema.is(PlanError)(cause)
          ? cause
          : new PlanError({ source: relative, field: "$", detail: String(cause) }),
    });
    if (
      canonical(original) === canonical(output) &&
      !(before.kind === "absent" && current !== undefined)
    ) {
      return before;
    }
    let content = jsonContent(output);
    if (before.kind === "file" && format === "jsonc") {
      content = editJsonc(Buffer.from(before.base64, "base64").toString(), original, output);
      const parsed = yield* decode(relative, state(content, before, false), true);
      if (canonical(parsed) !== canonical(output)) {
        return yield* new PlanError({
          source: relative,
          field: "$",
          detail: "Could not preserve JSONC structure",
        });
      }
    }
    return state(content, before, current?.file.executable ?? false);
  });
}
function contributionState(
  target: Target,
  ownership: OwnershipChanges,
): Effect.Effect<FileState, PlanError> {
  const { before, current, prior, attempts } = target;
  if (current?.file.operation === "seed") {
    return Effect.succeed(
      before.kind === "absent"
        ? state(current.file.content, before, current.file.executable)
        : before,
    );
  }
  if (current?.file.operation === "replace") {
    return Effect.succeed(state(current.file.content, before, current.file.executable));
  }
  if (current === undefined && prior?.file.operation === "replace") {
    return Effect.succeed({ kind: "absent" });
  }
  return [current, prior, ...attempts].some((entry) => entry?.file.operation === "compose")
    ? composeFile(target, ownership)
    : Effect.succeed(before);
}
function applicable(entry: Contribution | undefined, exists: boolean, snapshot: TargetSnapshot) {
  const guard = entry?.file.unlessExists;
  if (guard !== undefined && snapshot.files[guard]?.kind !== "absent") {
    return undefined;
  }
  return entry?.file.ifExists === true && !exists ? undefined : entry;
}
function planFiles(
  snapshot: TargetSnapshot,
  selected: ReadonlyMap<string, Contribution>,
  prior: ReadonlyMap<string, Contribution>,
  {
    intent,
    previous,
    pending,
  }: {
    intent: ResolvedInputs["intent"];
    previous: PlanOptions["managed"];
    pending: readonly {
      readonly files: ReadonlyMap<string, Contribution>;
      readonly managed: NonNullable<PlanOptions["managed"]>;
    }[];
  },
) {
  return Effect.gen(function* () {
    const files: FileChange[] = [];
    const managed: Record<string, Record<string, Ownership>> = {};
    Object.setPrototypeOf(managed, null);
    function add(path: string, before: FileState, after: FileState, reasons: readonly string[]) {
      const change = kind(before, after);
      files.push({
        path,
        before,
        after,
        kind: change,
        conflict: before.kind === "file" && change !== "noop",
        reasons,
      });
    }
    for (const [relative, before] of Object.entries(snapshot.files)) {
      if (relative === selectionFilename) {
        continue;
      }
      const current = applicable(selected.get(relative), before.kind === "file", snapshot);
      const owned = previous?.[relative];
      const old = applicable(prior.get(relative), owned !== undefined, snapshot);
      const attempts = pending.flatMap(({ files: attempted, managed: added }) => {
        const entry = attempted.get(relative);
        const ownership = added[relative];
        return entry === undefined || ownership === undefined
          ? []
          : [{ file: entry.file, ownership }];
      });
      const next: Record<string, Ownership> = {};
      const after = yield* contributionState(
        { relative, before, current, prior: old, attempts },
        { previous: owned ?? {}, next },
      );
      // An empty record distinguishes an applied conditional file from an absent target.
      if (current?.file.ifExists === true || Object.keys(next).length > 0) {
        managed[relative] = next;
      }
      add(relative, before, after, current?.owners ?? old?.owners ?? []);
    }
    const before = snapshot.files[selectionFilename];
    assert(before !== undefined);
    const saved = Object.keys(managed).length === 0 ? intent : { ...intent, managed };
    const content = yield* encodeSavedIntent(saved).pipe(
      Effect.mapError(
        (cause) => new PlanError({ source: selectionFilename, field: "$", detail: cause.message }),
      ),
    );
    add(selectionFilename, before, state(content, before, false), [
      "saved sources, selections, answers and ownership",
    ]);
    return files;
  });
}
/** Compose all sources against one complete target snapshot. Never writes or executes policy. */
export function planProject(
  projectRoot: string,
  resolved: ResolvedInputs,
  options: PlanOptions = {},
): Effect.Effect<ChangePlan, PlanError> {
  return Effect.gen(function* () {
    const selected = orderedBundles(resolved.policy.bundles);
    const previous = options.previousBundles ?? [];
    const currentFiles = yield* collectFiles(selected);
    const priorFiles = yield* collectFiles(previous);
    const pending = yield* Effect.forEach(
      options.pending ?? [],
      ({ bundles: attempted, managed }) =>
        collectFiles(attempted).pipe(
          Effect.map((attemptedFiles) => ({ files: attemptedFiles, managed })),
        ),
    );
    const guards = [...currentFiles.values(), ...priorFiles.values()].flatMap(
      ({ file }) => file.unlessExists ?? [],
    );
    const paths = [
      ...new Set([
        selectionFilename,
        ...guards,
        ...currentFiles.keys(),
        ...priorFiles.keys(),
        ...pending.flatMap(({ managed }) => Object.keys(managed)),
      ]),
    ].toSorted();
    const snapshot = yield* readTargetSnapshot(projectRoot, paths);
    const files = yield* planFiles(snapshot, currentFiles, priorFiles, {
      intent: resolved.intent,
      previous: options.managed,
      pending,
    });
    const sources = resolved.policy.sources
      .toSorted((a, b) => compare(a.repository, b.repository))
      .map(({ repository, commit }) => ({ repository, commit }));
    const bundles = selected.map((bundle) => ({
      key: bundle.key,
      ...(bundle.declaration.activateWhen === undefined
        ? {}
        : { activatedBy: bundle.declaration.activateWhen.all.map((item) => item.selected) }),
      explicit:
        resolved.policy.sources
          .find((source) => source.repository === bundle.repository)
          ?.bundles.includes(bundle.id) ?? false,
      requiredBy: selected
        .filter(
          (other) =>
            other.repository === bundle.repository &&
            other.declaration.requires?.includes(bundle.id) === true,
        )
        .map((other) => other.key),
    }));
    const notes = selected.flatMap(({ key, declaration }) =>
      [
        ...(declaration.note !== undefined ? [{ message: declaration.note }] : []),
        ...(declaration.notes ?? []),
      ].map(({ message }) => ({ bundle: key, name: declaration.name, message })),
    );
    if (selected.some((bundle) => bundle.files.some((file) => file.guideTitle !== undefined))) {
      notes.push({
        bundle: "buttons",
        name: "Project conventions",
        message:
          "Commit .buttons/ alongside .buttons.json. Consider adding this line to AGENTS.md or CONTRIBUTING.md:\n\nBefore introducing a new pattern, consult the relevant guides in [.buttons/README.md](.buttons/README.md).",
      });
    }
    return {
      sources,
      bundles,
      notes,
      snapshot,
      files,
      requiresConfirmation: files.some((file) => file.conflict),
      complete: true,
      deferred: [],
    };
  });
}
