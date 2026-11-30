import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Layer, Option, Runtime, Schema, Stdio, Stream } from "effect";
import { Argument, CliConfig, Command, Flag, GlobalFlag } from "effect/cli";

import manifest from "../package.json" with { type: "json" };
import { applySavedPlan, inspectSource, savePlan } from "./modules/headless/index.ts";
import { Cancelled, setup, type SetupOptions } from "./modules/setup/index.ts";
import {
  makeTerminalPresentation,
  describeFailure,
  showBundleNotes,
  showPlan,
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
  readonly [Runtime.errorReported] = false;
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const writeError = (message: string) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(`${message}\n`), stdio.stderr()));

const runSetup = (change: Pick<SetupOptions, "command" | "repository"> = {}) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const presentation = yield* makeTerminalPresentation;
    const report = yield* setup({
      ...change,
      interactive: (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal),
      projectRoot: process.cwd(),
      presentation,
    });
    if (report.status === "declined") {
      yield* Console.log("Plan declined. No project writes or installation.");
    }
  }).pipe(
    Effect.catch((cause) =>
      writeError(describeFailure(cause)).pipe(
        Effect.andThen(
          Schema.is(Cancelled)(cause) ? Effect.interrupt : new ReportedFailure({ cause }),
        ),
      ),
    ),
  );

function runHeadless<A, E extends { readonly _tag: string; readonly message: string }>(
  operation: Effect.Effect<A, E>,
  asJson: boolean,
  show: (result: A) => void,
  jsonValue: (result: A) => unknown = (result) => result,
) {
  return Effect.matchEffect(operation, {
    onSuccess: (result) =>
      asJson ? Console.log(encodeJson(jsonValue(result))) : Effect.sync(() => show(result)),
    onFailure: (cause) =>
      writeError(
        asJson
          ? encodeJson({ error: { code: cause._tag, message: cause.message, details: cause } })
          : describeFailure(cause),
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
  ({ repository, json }) =>
    runHeadless(inspectSource(repository), json, (source) => {
      console.log(`Policy: ${source.repository}@${source.commit}`);
      const { bundles } = source;
      if (bundles.length === 0) {
        console.log("No bundles available.");
      }
      for (const bundle of bundles) {
        const name = stripVTControlCharacters(bundle.name);
        console.log(`- ${bundle.id}: ${name}${bundle.hidden ? " (dependency only)" : ""}`);
        console.log(`  ${stripVTControlCharacters(bundle.description)}`);
        if (bundle.requires.length > 0) {
          console.log(`  Requires: ${bundle.requires.join(", ")}`);
        }
        for (const input of bundle.inputs) {
          console.log(
            `  Input ${input.id} (${input.type}): ${stripVTControlCharacters(input.prompt)}`,
          );
        }
      }
    }),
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
    runHeadless(
      savePlan({ projectRoot: process.cwd(), packageRoot, configFile: config, out }),
      json,
      ({ saved, output }) => {
        console.log(`Package manager: ${saved.manager}`);
        showPlan(saved.plan);
        console.log(
          `Plan saved: ${output}\nNo project configuration changed; no installation performed.`,
        );
      },
      ({ saved }) => saved,
    ),
).pipe(Command.withDescription("Write a reviewable plan without changing project configuration"));

const apply = Command.make(
  "apply",
  { planFile: Argument.String("plan-file"), json: jsonFlag },
  ({ planFile, json }) =>
    runHeadless(applySavedPlan(resolve(planFile), packageRoot), json, (report) => {
      console.log(
        `Completed: ${report.completed.length} operations; dependencies ${report.dependencyWork}.`,
      );
      showBundleNotes(report.notes);
    }),
).pipe(Command.withDescription("Apply the specified saved plan without prompting"));

const buttons = Command.make("buttons").pipe(
  Command.withDescription("Set up and maintain shared project conventions"),
  Command.withSubcommands([setupCommand, source, plan, apply]),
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
