import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Layer, Option, Runtime, Schema, Stdio, Stream } from "effect";
import { Argument, CliConfig, Command, Flag, GlobalFlag } from "effect/cli";

import manifest from "../package.json" with { type: "json" };
import { validatePolicy } from "./modules/policy/index.ts";
import {
  applySavedPlan,
  Cancelled,
  inspectSource,
  savePlan,
  setup,
  type SetupOptions,
} from "./modules/setup/index.ts";
import {
  showApplicationReport,
  showDeclined,
  showFailure,
  showSavedPlan,
  showSourceInspection,
  withTerminalPresentation,
} from "./modules/terminal/index.ts";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryArgument = Argument.String("repository").pipe(
  Argument.withDescription("GitHub policy source in owner/repo form"),
);
const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Emit a machine-readable JSON result"),
);

class ReportedFailure extends Schema.TaggedError<
  ReportedFailure,
  { readonly brand: unique symbol }
>()("ReportedFailure", {
  cause: Schema.Defect(),
}) {
  override readonly [Runtime.errorReported] = false;
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const writeError = (message: string) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(`${message}\n`), stdio.stderr()));

const runSetup = (change: Pick<SetupOptions, "command" | "repository"> = {}) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const interactive = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal);
    const report = yield* withTerminalPresentation(interactive, (presentation) =>
      setup({ ...change, interactive, projectRoot: process.cwd(), presentation }),
    );
    if (report.status === "declined") {
      yield* showDeclined;
    }
  }).pipe(
    Effect.catch((cause) =>
      showFailure(cause).pipe(
        Effect.andThen(
          Schema.is(Cancelled)(cause) ? Effect.interrupt : new ReportedFailure({ cause }),
        ),
      ),
    ),
  );

function presentResult<A, E extends { readonly _tag: string; readonly message: string }>(
  operation: Effect.Effect<A, E>,
  asJson: boolean,
  show: (result: A) => void,
  jsonValue: (result: A) => unknown = (result) => result,
) {
  return Effect.matchEffect(operation, {
    onSuccess: (result) =>
      asJson ? Console.log(encodeJson(jsonValue(result))) : Effect.sync(() => show(result)),
    onFailure: (cause) =>
      (asJson
        ? writeError(
            encodeJson({ error: { code: cause._tag, message: cause.message, details: cause } }),
          )
        : showFailure(cause)
      ).pipe(Effect.andThen(new ReportedFailure({ cause }))),
  });
}

const setupCommand = Command.make("setup", {}, () => runSetup()).pipe(
  Command.withDescription("Edit saved bundle selections and review the resulting plan"),
);
const add = Command.make("add", { repository: repositoryArgument }, ({ repository }) =>
  runSetup({ command: "add", repository }),
).pipe(Command.withDescription("Choose bundles from a new policy source and review the plan"));
const update = Command.make(
  "update",
  { repository: repositoryArgument.pipe(Argument.optional) },
  ({ repository }) =>
    runSetup({
      command: "update",
      ...(Option.isSome(repository) ? { repository: repository.value } : {}),
    }),
).pipe(Command.withDescription("Review updates to one source or all saved sources"));
const remove = Command.make("remove", { repository: repositoryArgument }, ({ repository }) =>
  runSetup({ command: "remove", repository }),
).pipe(Command.withDescription("Review removing a source and its managed contributions"));
const inspect = Command.make(
  "inspect",
  { repository: repositoryArgument, json: jsonFlag },
  ({ repository, json }) => presentResult(inspectSource(repository), json, showSourceInspection),
).pipe(
  Command.withDescription("Show the resolved revision, bundles, and inputs without prompting"),
);
const source = Command.make("source").pipe(
  Command.withDescription("Manage and inspect policy sources"),
  Command.withSubcommands([add, update, remove, inspect]),
);

const plan = Command.make(
  "plan",
  {
    config: Flag.String("config").pipe(Flag.withDescription("Path to the setup configuration")),
    out: Flag.String("out").pipe(Flag.withDescription("Path to a new plan file")),
    json: jsonFlag,
  },
  ({ config, out, json }) =>
    presentResult(
      savePlan({ projectRoot: process.cwd(), packageRoot, configFile: config, out }),
      json,
      showSavedPlan,
      ({ saved }) => saved,
    ),
).pipe(Command.withDescription("Write a reviewable plan without changing project configuration"));

const apply = Command.make(
  "apply",
  { planFile: Argument.String("plan-file"), json: jsonFlag },
  ({ planFile, json }) =>
    presentResult(applySavedPlan(resolve(planFile), packageRoot), json, showApplicationReport),
).pipe(Command.withDescription("Apply the specified saved plan without prompting"));

const validate = Command.make(
  "validate",
  {
    directory: Argument.String("directory").pipe(
      Argument.withDescription("Local policy repository root (defaults to the current directory)"),
      Argument.optional,
    ),
  },
  ({ directory }) =>
    validatePolicy(
      resolve(
        Option.getOrElse(directory, () => "."),
        "policy",
      ),
    ).pipe(
      Effect.flatMap((diagnostics) =>
        diagnostics.length === 0
          ? Effect.void
          : writeError(diagnostics.map((diagnostic) => diagnostic.message).join("\n")).pipe(
              Effect.andThen(new ReportedFailure({ cause: diagnostics })),
            ),
      ),
    ),
).pipe(Command.withDescription("Check every local policy bundle without fetching or applying it"));

const buttons = Command.make("buttons").pipe(
  Command.withDescription("Set up and maintain shared project conventions"),
  Command.withSubcommands([setupCommand, source, plan, apply, validate]),
);

Command.run(buttons, { version: manifest.version }).pipe(
  Effect.provide(
    Layer.merge(
      NodeServices.layer,
      CliConfig.layer({
        // Only the interactive workflow commands should open prompts.
        builtIns: GlobalFlag.BuiltIns.filter((flag) => flag !== GlobalFlag.Wizard),
      }),
    ),
  ),
  NodeRuntime.runMain,
);
