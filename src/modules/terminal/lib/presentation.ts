import { stripVTControlCharacters } from "node:util";

import * as clack from "@clack/prompts";
import { Effect, Exit, Schema, Stdio, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";

import { OperationError } from "../../../operation-error.ts";
import { safePath } from "../../../portable-path.ts";
import { ApplicationError, type ApplicationReport } from "../../application/index.ts";
import type { ChangePlan } from "../../planning/index.ts";
import type { DeclaredInput } from "../../policy/index.ts";
import { Cancelled, type SetupNotice, type SetupPresentation } from "../../setup/index.ts";
import { showBundleNotes } from "./notes.ts";

function validate(declaration: DeclaredInput, text: string) {
  if (
    declaration.input.type === "number" &&
    (text.trim().length === 0 || !Number.isFinite(Number(text)))
  ) {
    return "Enter a finite number.";
  }
  if (declaration.input.type === "path" && !safePath(text)) {
    return "Enter a safe path relative to the target package (for example src/app.css).";
  }
  return undefined;
}
function ask<A>(prompt: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: prompt,
    catch: (cause) => new OperationError({ detail: String(cause) }),
  }).pipe(
    Effect.filterOrElse(
      (answer): answer is Exclude<A, typeof clack.CANCEL_SYMBOL> => !clack.isCancel(answer),
      () => new Cancelled(),
    ),
  );
}

export function withTerminalPresentation<A, E, R>(
  interactive: boolean,
  use: (presentation: SetupPresentation) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      if (interactive) {
        clack.intro("Buttons");
      }
      return clack.spinner({
        cancelMessage: "Application interrupted. Inspect the project before retrying.",
      });
    }),
    (spinner) => use(presentation(spinner)),
    (spinner, exit) =>
      Effect.sync(() => {
        if (Exit.isFailure(exit)) {
          spinner.error("Setup did not complete.");
        } else {
          spinner.clear();
        }
      }),
  );
}

function presentation(spinner: clack.SpinnerResult): SetupPresentation {
  return {
    choices: (source, options, previous) =>
      options.length === 0
        ? Effect.sync(() => {
            clack.log.info(`No selectable bundles in ${source}.`);
            return [];
          })
        : ask((signal) =>
            clack.multiselect({
              message: `Choose ${source} (Space toggles, Enter confirms)`,
              options: options.map((bundle) => ({
                value: bundle.id,
                label: stripVTControlCharacters(bundle.declaration.name),
                hint: stripVTControlCharacters(bundle.declaration.description),
              })),
              initialValues: [...previous],
              required: false,
              showInstructions: false,
              signal,
            }),
          ),
    input: (declaration) => {
      const message = stripVTControlCharacters(
        `${declaration.input.prompt} (${declaration.bundle}/${declaration.input.id})`,
      );
      if (declaration.input.type === "boolean") {
        return ask((signal) =>
          clack.confirm({ message, initialValue: declaration.initialValue === true, signal }),
        );
      }
      return ask((signal) =>
        clack.text({
          message,
          ...(declaration.initialValue === undefined
            ? {}
            : {
                initialValue: String(declaration.initialValue),
              }),
          validate: (value) => validate(declaration, value ?? ""),
          signal,
        }),
      ).pipe(Effect.map((value) => (declaration.input.type === "number" ? Number(value) : value)));
    },
    manager: (question) =>
      Effect.sync(() =>
        clack.note([question.reason, ...question.evidence].join("\n"), "Target package manager"),
      ).pipe(
        Effect.andThen(
          ask((signal) =>
            clack.select({
              message: "Which package manager should modify this package?",
              options: question.choices.map((value) => ({ value, label: value })),
              signal,
            }),
          ),
        ),
      ),
    confirm: (question) =>
      ask((signal) =>
        clack.confirm({
          message:
            question.kind === "apply"
              ? "Apply this plan, then run the package manager's install (including lifecycle scripts)?"
              : `Replace retired explicit selections ${question.ids.join(", ")} with the displayed choices?`,
          initialValue: false,
          signal,
        }),
      ),
    note: showNotice,
    plan: (plan) => showPlan(plan, "setup"),
    applying: () => spinner.start("Applying approved configuration, then installing dependencies"),
    complete: (report) => {
      spinner.stop("Configuration and dependency installation finished.");
      const files = report.completed.filter(
        (operation) => operation.kind === "write-file" || operation.kind === "remove-file",
      );
      clack.outro(
        `Completed: ${files.length} file changes; dependencies ${report.dependencyWork}.`,
      );
      showBundleNotes(report.notes, true);
    },
  };
}

function showNotice(notice: SetupNotice): void {
  if (notice.kind === "no-sources") {
    clack.outro("No policy sources configured. Run: buttons source add owner/repo");
  } else if (notice.kind === "retired-selections") {
    clack.log.warn(
      `${notice.repository}: saved selections are missing or dependency-only: ${notice.ids.join(", ")}. Revise selections explicitly before proceeding.`,
    );
  } else {
    clack.log.info(
      `Included dependency ${notice.bundle}; required by ${notice.requiredBy.join(", ")}`,
    );
  }
}

export const showDeclined = Effect.sync(() =>
  clack.cancel("Plan declined. No project writes or installation."),
);

export function showPlan(plan: ChangePlan, mode: "setup" | "result" = "result"): void {
  const files = plan.files.filter((file) => file.kind !== "noop");
  const entries = plan.packageEntries.filter((entry) => entry.kind !== "noop");
  const title = "Read-only change plan";
  const details = [
    `Target: ${plan.snapshot.root}`,
    ...(plan.sources ?? []).map((source) => `Policy: ${source.repository}@${source.commit}`),
    ...(plan.bundles ?? []).map(
      (bundle) =>
        `${bundle.explicit ? "Selected" : "Dependency"}: ${bundle.key}${bundle.requiredBy.length === 0 ? "" : `; required by ${bundle.requiredBy.join(", ")}`}`,
    ),
    ...files.map(
      (file) =>
        `${file.kind}: ${file.path}${file.conflict ? " [conflict]" : ""}\n  ${file.reasons.join("; ")}`,
    ),
    ...entries.map(
      (entry) =>
        `${entry.kind}: ${entry.section}.${entry.name}${entry.conflict ? " [conflict]" : ""}: ${JSON.stringify(entry.before)} → ${JSON.stringify(entry.after)}`,
    ),
    files.length > 0 ? "" : "Configuration already matches; no file writes.",
    "Dependencies: run the selected package manager's install after configuration.",
    "Normal installation uses project settings and may run lifecycle scripts; setup does not audit the installed tree.",
  ]
    .filter(Boolean)
    .join("\n");
  if (mode === "setup" || process.stdout.isTTY) {
    clack.note(details, title, { withGuide: mode === "setup" });
  } else {
    console.log(`${title}\n${details}`);
  }
}

function describePartialFailure(report: ApplicationReport): string {
  return [
    `Completed: ${report.completed.length === 0 ? "none" : report.completed.map((op) => `${op.kind} ${op.path}`).join(", ")}`,
    `Incomplete: ${report.incomplete.length === 0 ? "none" : report.incomplete.map((op) => `${op.kind} ${op.path}`).join(", ")}`,
    `Dependencies: ${report.dependencyWork}.`,
    report.retry ?? "Inspect the project before retrying.",
    "Already applied changes remain; no rollback was performed.",
  ].join("\n");
}

export function showFailure(error: unknown): Effect.Effect<void, PlatformError, Stdio.Stdio> {
  const cancelled = Schema.is(Cancelled)(error);
  const detail = error instanceof Error ? error.message : String(error);
  const message = cancelled
    ? "Cancelled before application. No project writes or installation."
    : detail;
  const title = "Partial completion / failure";
  const partial = Schema.is(ApplicationError)(error)
    ? describePartialFailure(error.report)
    : undefined;
  return Stdio.Stdio.use((stdio) =>
    Effect.flatMap(stdio.stderrIsTerminal, (interactive) => {
      if (interactive) {
        return Effect.sync(() => {
          const output = process.stderr;
          if (cancelled) {
            clack.cancel(message, { output });
          } else {
            clack.log.error(message, { output });
            if (partial !== undefined) {
              clack.note(partial, title, { output });
            }
          }
        });
      }
      const plain = partial === undefined ? message : `${message}\n${title}\n${partial}`;
      return Stream.run(Stream.make(`${plain}\n`), stdio.stderr());
    }),
  );
}
