import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect } from "effect";

import { objects } from "../../../../tests/shared/assertions.ts";
import { json } from "../../../../tests/shared/assertions.ts";
import { fixture, snapshot } from "../../../../tests/shared/fixtures.ts";
import {
  planProject,
  type ChangePlan,
  type PlanError,
  type PlanOptions,
} from "../../planning/index.ts";
import {
  loadPreviousIntent,
  resolveInputs,
  type BundleError,
  type PolicySelections,
} from "../../policy/index.ts";
import type { applyPlan, ApplicationError, ApplicationReport } from "../index.ts";
const empty: PolicySelections = ["base"];
export async function setup(t: Parameters<typeof fixture>[0]): Promise<
  Awaited<ReturnType<typeof fixture>> & {
    plan: (
      selections?: PolicySelections,
      options?: Partial<PlanOptions>,
    ) => Effect.Effect<ChangePlan, BundleError | PlanError>;
    put: (relative: string, content: string | object) => Promise<void>;
  }
> {
  const f = await fixture(t);
  await f.write("base/files/.oxfmtrc.json", "{}\n");
  const declarationFile = path.join(f.policy, "base/bundle.json");
  const declaration = json(await fs.readFile(declarationFile, "utf8"));
  const files = [];
  for (const file of objects(declaration.files)) {
    files.push(file.target === "package.json" ? file : { ...file, operation: "replace" });
  }
  await fs.writeFile(declarationFile, JSON.stringify({ ...declaration, files }));
  const plan = Effect.fnUntraced(function* (
    selections: PolicySelections = empty,
    options: Partial<PlanOptions> = {},
  ) {
    const loaded = yield* f.load(selections);
    const resolved = yield* resolveInputs(loaded, {});
    const previous = yield* loadPreviousIntent(f.project);
    const pending = yield* Effect.forEach(previous?.pending ?? [], ({ sources, managed }) =>
      f
        .load(sources.flatMap((source) => source.bundles))
        .pipe(Effect.map(({ bundles }) => ({ bundles, managed }))),
    );
    return yield* planProject(f.project, resolved, {
      managed: previous?.managed,
      pending,
      ...options,
    });
  });
  const put = async (relative: string, content: string | object) => {
    const destination = path.join(f.project, relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(
      destination,
      typeof content === "string" ? content : JSON.stringify(content),
    );
  };
  return { ...f, plan, put };
}
export function failure(
  effect: ReturnType<typeof applyPlan>,
): Effect.Effect<ApplicationError, ApplicationReport> {
  return Effect.flip(effect);
}
export async function mtimes(project: string): Promise<Record<string, bigint>> {
  const entries = await snapshot(project);
  return Object.fromEntries(
    await Promise.all(
      Object.keys(entries).map(
        async (relative) =>
          [
            relative,
            (await fs.stat(path.join(project, relative), { bigint: true })).mtimeNs,
          ] as const,
      ),
    ),
  );
}
