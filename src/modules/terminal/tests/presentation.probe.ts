import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";

import { ApplicationError } from "../../application/index.ts";
import { Cancelled } from "../../setup/index.ts";
import { showFailure, withTerminalPresentation } from "../index.ts";

switch (process.argv[2]) {
  case "preview": {
    await Effect.runPromise(
      withTerminalPresentation(true, (ui) =>
        Effect.sync(() => {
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
          ui.applying();
          ui.complete({
            status: "completed",
            completed: [{ kind: "write-file", path: "config.json" }],
            incomplete: [],
            dependencyWork: "completed",
            notes: [
              {
                bundle: "example/fork:base",
                name: "Fixture tools",
                message: "**MIGRATION NOTE**\n\nRead docs/guide.md.\nKeep this second line.\x1b[2J",
              },
              {
                bundle: "other/policy:extra",
                name: "Other tools",
                message: "Review the generated files.",
              },
            ],
          });
        }),
      ),
    );
    break;
  }
  case "failure": {
    const failure = new ApplicationError({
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
    });
    await Effect.runPromise(
      withTerminalPresentation(true, (ui) =>
        Effect.sync(ui.applying).pipe(Effect.andThen(failure)),
      ).pipe(Effect.catch(showFailure), Effect.provide(NodeServices.layer)),
    );
    break;
  }
  case "cancel":
    await Effect.runPromise(showFailure(new Cancelled()).pipe(Effect.provide(NodeServices.layer)));
    break;
  case undefined:
  default:
    throw new Error("Unknown presentation scenario");
}
