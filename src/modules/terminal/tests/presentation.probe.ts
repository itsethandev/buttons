import { ApplicationError } from "../../application/index.ts";
import { Cancelled } from "../../setup/index.ts";
import { describeFailure, makeTerminalPresentation } from "../index.ts";

const ui = await Effect.runPromise(
  makeTerminalPresentation.pipe(Effect.provide(NodeServices.layer)),
);
switch (process.argv[2]) {
  case "preview":
    ui.plan({
      snapshot: { root: "/fixture", files: {} },
      files: [
        {
          path: "config.json",
          before: { kind: "absent" },
          after: { kind: "absent" },
          kind: "replacement",
          conflict: true,
          reasons: ["selected configuration"],
        },
      ],
      packageEntries: [
        {
          section: "scripts",
          name: "check",
          before: "old",
          after: "new",
          kind: "replacement",
          conflict: true,
        },
      ],
      requiresConfirmation: true,
      complete: true,
      deferred: [],
    });
    ui.complete({
      status: "completed",
      completed: [{ kind: "write-file", path: "config.json" }],
      incomplete: [],
      dependencyWork: "completed",
      notes: [
        {
          bundle: "example/fork:base",
          name: "Fixture tools",
          message: "**MIGRATION NOTE**\n\nRead docs/guide.md.\nKeep this second line.",
        },
        {
          bundle: "other/policy:extra",
          name: "Other tools",
          message: "Review the generated files.",
        },
      ],
    });
    break;
  case "failure":
    console.error(
      describeFailure(
        new ApplicationError({
          phase: "dependencies",
          detail: "Install failed",
          report: {
            status: "failed",
            completed: [{ kind: "write-file", path: "config.json" }],
            incomplete: [{ kind: "install-dependencies", path: "package.json" }],
            dependencyWork: "started",
            notes: [],
            retry: "Fix installation and retry.",
          },
        }),
      ),
    );
    break;
  case "cancel":
    console.error(describeFailure(new Cancelled()));
    break;
  case undefined:
  default:
    throw new Error("Unknown presentation scenario");
}
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
