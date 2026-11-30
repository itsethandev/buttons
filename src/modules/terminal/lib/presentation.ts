import { stripVTControlCharacters } from "node:util";

import { Console, Effect, Schema } from "effect";
import { Prompt } from "effect/cli";

import { safePath } from "../../../portable-path.ts";
import { ApplicationError } from "../../application/index.ts";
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
export const makeTerminalPresentation = Effect.gen(function* () {
  const environment = yield* Effect.context<Prompt.Environment>();
  const ask = <A>(prompt: Prompt.Prompt<A>) =>
    prompt.pipe(
      Effect.provideContext(environment),
      Effect.mapError(() => new Cancelled()),
    );

  return {
    choices: (source, options, previous) =>
      options.length === 0
        ? Console.log(`No selectable bundles in ${source}.`).pipe(Effect.as([]))
        : ask(
            Prompt.MultiSelect({
              message: `Choose ${source} (Space toggles, Enter confirms)`,
              choices: options.map((bundle) => ({
                value: bundle.id,
                title: stripVTControlCharacters(bundle.declaration.name),
                ...(bundle.declaration.description === undefined
                  ? {}
                  : { description: stripVTControlCharacters(bundle.declaration.description) }),
                selected: previous.includes(bundle.id),
              })),
            }),
          ),
    input: (declaration) => {
      const message = stripVTControlCharacters(
        `${declaration.input.prompt} (${declaration.bundle}/${declaration.input.id})`,
      );
      if (declaration.input.type === "boolean") {
        return ask(Prompt.Confirm({ message, initial: declaration.initialValue === true }));
      }
      return ask(
        Prompt.String({
          message,
          ...(declaration.initialValue === undefined
            ? {}
            : { default: String(declaration.initialValue) }),
          validate: (value) => {
            const problem = validate(declaration, value);
            return problem === undefined ? Effect.succeed(value) : Effect.fail(problem);
          },
        }),
      ).pipe(Effect.map((value) => (declaration.input.type === "number" ? Number(value) : value)));
    },
    manager: (question) =>
      Console.log(
        ["Target package manager", question.reason, ...question.evidence].join("\n"),
      ).pipe(
        Effect.andThen(
          ask(
            Prompt.Select({
              message: "Which package manager should modify this package?",
              choices: question.choices.map((value) => ({ value, title: value })),
            }),
          ),
        ),
      ),
    confirm: (question) =>
      ask(
        Prompt.Confirm({
          message:
            question.kind === "apply"
              ? "Apply this plan, then run the package manager's install (including lifecycle scripts)?"
              : `Replace retired explicit selections ${question.ids.join(", ")} with the displayed choices?`,
        }),
      ),
    note: (notice) => console.log(describeNotice(notice)),
    plan: showPlan,
    applying: () => console.log("Applying approved configuration, then installing dependencies…"),
    complete: (report) => {
      const files = report.completed.filter(
        (operation) => operation.kind === "write-file" || operation.kind === "remove-file",
      );
      console.log(
        `Completed: ${files.length} file changes; dependencies ${report.dependencyWork}.`,
      );
      showBundleNotes(report.notes);
    },
  } satisfies SetupPresentation;
});

function describeNotice(notice: SetupNotice): string {
  if (notice.kind === "no-sources") {
    return "No policy sources configured. Run: buttons source add owner/repo";
  }
  if (notice.kind === "retired-selections") {
    return `${notice.repository}: saved selections are missing or dependency-only: ${notice.ids.join(", ")}. Revise selections explicitly before proceeding.`;
  }
  return `Included dependency ${notice.bundle}; required by ${notice.requiredBy.join(", ")}`;
}

export const showDeclined = Console.log("Plan declined. No project writes or installation.");

export function showPlan(plan: ChangePlan): void {
  const files = plan.files.filter((file) => file.kind !== "noop");
  const entries = plan.packageEntries.filter((entry) => entry.kind !== "noop");
  console.log(
    [
      "Read-only change plan",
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
      .join("\n"),
  );
}

export function describeFailure(error: unknown): string {
  if (Schema.is(Cancelled)(error)) {
    return "Cancelled before application. No project writes or installation.";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (Schema.is(ApplicationError)(error)) {
    return [
      message,
      "Partial completion / failure",
      `Completed: ${error.report.completed.length === 0 ? "none" : error.report.completed.map((op) => `${op.kind} ${op.path}`).join(", ")}`,
      `Incomplete: ${error.report.incomplete.length === 0 ? "none" : error.report.incomplete.map((op) => `${op.kind} ${op.path}`).join(", ")}`,
      `Dependencies: ${error.report.dependencyWork}.`,
      error.report.retry ?? "Inspect the project before retrying.",
      "Already applied changes remain; no rollback was performed.",
    ].join("\n");
  }
  return message;
}
