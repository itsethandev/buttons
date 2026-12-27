import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { Effect } from "effect";

import { encodeJson, json } from "../../../../tests/shared/assertions.ts";
import { snapshot } from "../../../../tests/shared/fixtures.ts";
import { applySavedPlan, savePlan } from "../index.ts";

export type Bundle = "format" | "lint";
export type Revision = 1 | 2;
export interface Selection {
  readonly bundles: readonly Bundle[];
  readonly revision: Revision;
}
export type Project = Readonly<Record<string, string | ReturnType<typeof json>>>;

const repository = "example/policies";
const commit = (revision: Revision) => String(revision).repeat(40);

/** `lint` manages its rule and file; `format` seeds them. Both add ignored paths and a check. */
async function writePolicy(root: string, revision: Revision) {
  for (const id of ["format", "lint"] as const) {
    const directory = path.join(root, commit(revision), id);
    const text = `${id}-${revision}`;
    await fs.mkdir(path.join(directory, "files"), { recursive: true });
    await fs.writeFile(path.join(directory, "files/guide.md"), text);
    await fs.writeFile(
      path.join(directory, "files/config.json"),
      encodeJson({ rules: { [id]: text }, ignore: ["dist", text], check: text }),
    );
    await fs.writeFile(
      path.join(directory, "bundle.json"),
      encodeJson({
        name: id,
        description: id,
        files: [
          {
            source: "files/guide.md",
            target: `docs/${id}.md`,
            operation: id === "lint" ? "replace" : "seed",
          },
          {
            source: "files/config.json",
            target: "config.json",
            operation: "compose",
            format: "json",
            fields: {
              [`/rules/${id}`]: { mode: id === "lint" ? "replace" : "seed" },
              "/ignore": { merge: "append-unique" },
              "/check": { merge: "command-chain" },
            },
          },
        ],
      }),
    );
  }
}

/** Runs `use` with a temporary project, then deletes it. `plan` and `apply` match the CLI commands. */
export async function withProject(
  files: Readonly<Record<string, string>>,
  use: (project: {
    readonly root: string;
    /** Returns the saved plan's path, or "blocked" when command order conflicts. */
    readonly plan: (selection: Selection) => Promise<string>;
    readonly apply: (plan: string) => Promise<"applied" | "refused">;
    readonly read: () => Promise<Project>;
  }) => Promise<void>,
): Promise<void> {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "buttons-project-"));
  const root = path.join(temporary, "project");
  const policies = path.join(temporary, "policies");
  const packageRoot = path.join(temporary, "package");
  let plans = 0;
  try {
    await writePolicy(policies, 1);
    await writePolicy(policies, 2);
    for (const directory of ["bin", "src", "schemas"]) {
      await fs.mkdir(path.join(packageRoot, directory), { recursive: true });
    }
    await fs.writeFile(path.join(packageRoot, "package.json"), "{}");
    await fs.mkdir(root);
    for (const [file, content] of Object.entries(files)) {
      await fs.writeFile(path.join(root, file), content);
    }
    await use({
      root,
      plan: async ({ bundles, revision }) => {
        plans += 1;
        const configFile = path.join(temporary, `setup-${plans}.json`);
        const sources =
          bundles.length === 0
            ? []
            : [{ repository, commit: commit(revision), bundles, answers: {} }];
        await fs.writeFile(configFile, encodeJson({ schemaVersion: 2, sources }));
        return await Effect.runPromise(
          savePlan({
            projectRoot: root,
            packageRoot,
            configFile,
            out: path.join(temporary, `plan-${plans}.json`),
            sources: {
              resolve: (reference, pinned = commit(1)) =>
                Effect.succeed({
                  repository: reference,
                  commit: pinned,
                  root: path.join(policies, pinned),
                }),
            },
          }).pipe(
            Effect.map(({ output }) => output),
            Effect.catchIf(
              (error) => error.message.includes("Conflicting command order"),
              () => Effect.succeed("blocked"),
            ),
          ),
        );
      },
      apply: async (plan) =>
        await Effect.runPromise(
          applySavedPlan(plan, packageRoot).pipe(
            Effect.as("applied" as const),
            Effect.catchTag("ApplicationError", (error) =>
              error.phase === "validation"
                ? Effect.succeed("refused" as const)
                : Effect.fail(error),
            ),
          ),
        ),
      read: async () => {
        const { ".buttons.json": _saved, ...content } = await snapshot(root);
        return Object.fromEntries(
          Object.entries(content).map(([file, text]) => [
            file,
            file === "config.json" ? json(text) : text,
          ]),
        );
      },
    });
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
