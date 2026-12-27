import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";

import {
  assertTargetUnchanged,
  BundleNote,
  readTargetSnapshot,
  type PlanError,
  type ChangePlan,
  type FileChange,
  type FileState,
} from "../../planning/index.ts";
import {
  decodeSavedIntent,
  encodeSavedIntent,
  selectionFilename,
  type SavedIntent,
} from "../../policy/index.ts";
import { nodeApplicationFileSystem } from "../adapters.ts";
import { OperationError, type ApplicationFileSystem } from "../operations.ts";
export interface ApplicationOptions {
  readonly approved?: boolean;
  readonly fileSystem?: ApplicationFileSystem;
}
const Operation = Schema.Struct({
  kind: Schema.Literals(["create-directory", "write-file", "remove-file"]),
  path: Schema.String,
});
const Observed = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("absent") }),
  Schema.Struct({ kind: Schema.Literal("file"), base64: Schema.String, mode: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("directory"), mode: Schema.Finite }),
  Schema.Literal("unavailable"),
]);
const Report = Schema.Struct({
  status: Schema.Literals(["declined", "completed", "failed"]),
  completed: Schema.Array(Operation),
  incomplete: Schema.Array(Operation),
  notes: Schema.Array(BundleNote),
  failed: Schema.optionalKey(Operation),
  /** State observed after a failed file operation; unavailable means inspection also failed. */
  observed: Schema.optionalKey(Observed),
  retry: Schema.optionalKey(Schema.String),
});
export type ApplicationOperation = typeof Operation.Type;
export type ApplicationReport = typeof Report.Type;
export class ApplicationError extends Schema.TaggedError<
  ApplicationError,
  { readonly brand: unique symbol }
>()("ApplicationError", {
  phase: Schema.Literals(["validation", "filesystem"]),
  detail: Schema.String,
  report: Report,
}) {
  override get message(): string {
    return `${this.phase}: ${this.detail}`;
  }
}

const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new OperationError({ detail: cause instanceof Error ? cause.message : String(cause) }),
  });

const same = (a: FileState, b: FileState) =>
  a.kind === b.kind &&
  (a.kind === "absent" || (b.kind === "file" && a.base64 === b.base64 && a.mode === b.mode));
const operation = (file: FileChange): ApplicationOperation => ({
  kind: file.after.kind === "absent" ? "remove-file" : "write-file",
  path: file.path,
});

/** Execute only the complete, explicitly approved plan. Never reload or recompose policy. */
export function applyPlan(
  plan: ChangePlan,
  options: ApplicationOptions,
): Effect.Effect<ApplicationReport, ApplicationError> {
  return Effect.gen(function* () {
    // Publish pins and ownership only after all target writes succeed.
    const changed = plan.files.filter((file) => !same(file.before, file.after));
    const ordered = [
      ...changed.filter((file) => file.path !== selectionFilename),
      ...changed.filter((file) => file.path === selectionFilename),
    ];
    const completed: ApplicationOperation[] = [];
    let incomplete = ordered.map(operation);
    if (options.approved !== true) {
      return { status: "declined", completed, incomplete, notes: [] };
    }
    const failure = (
      phase: ApplicationError["phase"],
      detail: string,
      failed?: ApplicationOperation,
      observed?: ApplicationReport["observed"],
    ) =>
      new ApplicationError({
        phase,
        detail,
        report: {
          status: "failed",
          notes: [],
          completed: [...completed],
          incomplete:
            failed !== undefined &&
            !incomplete.some((entry) => entry.kind === failed.kind && entry.path === failed.path)
              ? [failed, ...incomplete]
              : [...incomplete],
          ...(failed !== undefined ? { failed } : {}),
          ...(observed !== undefined ? { observed } : {}),
          retry:
            "Inspect the reported partial state, fix the failure, then build and approve a fresh plan. Already applied configuration remains; no rollback was performed.",
        },
      });
    yield* validatePlan(plan, failure);
    const fileSystem = options.fileSystem ?? nodeApplicationFileSystem;
    const root = plan.snapshot.root;
    const selection = ordered.find((file) => file.path === selectionFilename);
    let recorded = selection?.before;
    if (selection !== undefined) {
      recorded = yield* recordAttempt(selection, ordered, { root, fileSystem }).pipe(
        Effect.catch((cause) => reportFileFailure(cause, selection, root, failure)),
      );
    }
    for (const planned of ordered) {
      const file =
        planned === selection && recorded !== undefined
          ? { ...planned, before: recorded }
          : planned;
      const currentOperation = operation(file);
      yield* applyFile(file, { root, fileSystem, completed, failure }).pipe(
        Effect.catch((cause) => reportFileFailure(cause, file, root, failure)),
      );
      completed.push(currentOperation);
      incomplete = incomplete.slice(1);
    }
    return { status: "completed", completed, incomplete, notes: plan.notes ?? [] };
  });
}

const readIntent = (state: FileState) =>
  state.kind === "absent"
    ? Effect.succeed<SavedIntent>({ schemaVersion: 2, sources: [] })
    : decodeSavedIntent(Buffer.from(state.base64, "base64").toString());

/** Before any file changes, save what this attempt may add beside the current selection. */
function recordAttempt(
  selection: FileChange,
  changed: readonly FileChange[],
  { root, fileSystem }: Pick<FileApplication, "root" | "fileSystem">,
) {
  return Effect.gen(function* () {
    const { before, after } = selection;
    const [current, { sources, managed = {} }] = yield* Effect.all([
      readIntent(before),
      readIntent(after),
    ]);
    const attempt = { sources, managed };
    const pending = current.pending ?? [];
    if (
      after.kind === "absent" ||
      !changed.some((file) => Object.values(managed[file.path] ?? {}).length > 0) ||
      pending.some((earlier) => isDeepStrictEqual(earlier, attempt))
    ) {
      return before;
    }
    const content = yield* encodeSavedIntent({ ...current, pending: [...pending, attempt] });
    const recorded = { ...after, base64: Buffer.from(content).toString("base64") };
    yield* fileSystem.writeFile(
      path.join(root, selection.path),
      recorded,
      before.kind === "absent",
    );
    return recorded;
  }).pipe(Effect.mapError((cause) => new OperationError({ detail: cause.message })));
}

type Failure = (
  phase: ApplicationError["phase"],
  detail: string,
  failed?: ApplicationOperation,
  observed?: ApplicationReport["observed"],
) => ApplicationError;

function validatePlan(plan: ChangePlan, failure: Failure) {
  return Effect.gen(function* () {
    if (!plan.complete) {
      return yield* failure(
        "validation",
        "Incomplete plan; finish deferred planning before approval",
      );
    }
    // A plan is trusted application data, but observations must cover every approved operation.
    for (const file of plan.files) {
      const before = plan.snapshot.files[file.path];
      if (before === undefined || !same(before, file.before)) {
        return yield* failure("validation", `Missing or inconsistent snapshot: ${file.path}`);
      }
    }
    yield* assertTargetUnchanged(plan.snapshot).pipe(
      Effect.mapError((cause) => failure("validation", cause.message)),
    );
    return undefined;
  });
}

type FileApplication = {
  root: string;
  fileSystem: ApplicationFileSystem;
  completed: ApplicationOperation[];
  failure: Failure;
};
function createParents(relativePath: string, context: FileApplication) {
  return Effect.gen(function* () {
    const { root, fileSystem, completed, failure } = context;
    const parts = relativePath.split("/");
    for (let length = 1; length < parts.length; length++) {
      const relative = parts.slice(0, length).join("/");
      const destination = path.join(root, relative);
      const stat = yield* io(async () => {
        try {
          return await fs.lstat(destination);
        } catch (cause) {
          if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
            return undefined;
          }
          throw cause;
        }
      });
      if (stat !== undefined) {
        if (!stat.isDirectory()) {
          return yield* new OperationError({
            detail: `${relative}: Expected a directory, not a symlink`,
          });
        }
        continue;
      }
      const mkdir: ApplicationOperation = { kind: "create-directory", path: relative };
      yield* fileSystem
        .createDirectory(destination)
        .pipe(Effect.mapError((cause) => failure("filesystem", cause.message, mkdir)));
      completed.push(mkdir);
    }
    return undefined;
  });
}

function applyFile(file: FileChange, context: FileApplication) {
  return Effect.gen(function* () {
    const { root, fileSystem } = context;
    const snapshot = { root, files: { [file.path]: file.before } };
    // Recheck root, parents, leaf, bytes, and mode immediately before each operation.
    yield* assertTargetUnchanged(snapshot);
    if (file.after.kind === "file") {
      yield* createParents(file.path, context);
      yield* assertTargetUnchanged(snapshot);
      yield* fileSystem.writeFile(
        path.join(root, file.path),
        file.after,
        file.before.kind === "absent",
      );
    } else {
      yield* fileSystem.removeFile(path.join(root, file.path));
    }
    const actual = yield* readTargetSnapshot(root, [file.path]);
    const observedFile = actual.files[file.path];
    if (observedFile === undefined || !same(observedFile, file.after)) {
      return yield* new OperationError({
        detail: `${file.path}: Operation did not produce the approved bytes and mode`,
      });
    }
    return undefined;
  });
}

function observeFailure(root: string, failed: ApplicationOperation | undefined, file: FileChange) {
  if (failed?.kind === "create-directory") {
    return io(async () => {
      const stat = await fs.lstat(path.join(root, failed.path));
      return stat.isDirectory()
        ? { kind: "directory" as const, mode: stat.mode & 0o777 }
        : ("unavailable" as const);
    }).pipe(Effect.orElseSucceed(() => "unavailable" as const));
  }
  return readTargetSnapshot(root, [file.path]).pipe(
    Effect.map((snapshot) => snapshot.files[file.path] ?? ("unavailable" as const)),
    Effect.orElseSucceed(() => "unavailable" as const),
  );
}

function reportFileFailure(
  cause: OperationError | ApplicationError | PlanError,
  file: FileChange,
  root: string,
  failure: Failure,
) {
  return Effect.gen(function* () {
    const failed = Schema.is(ApplicationError)(cause) ? cause.report.failed : operation(file);
    const observed = yield* observeFailure(root, failed, file);
    if (Schema.is(ApplicationError)(cause)) {
      return yield* new ApplicationError({
        phase: cause.phase,
        detail: cause.detail,
        report: { ...cause.report, observed },
      });
    }
    return yield* failure("filesystem", cause.message, operation(file), observed);
  });
}
