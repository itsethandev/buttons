/*
 * This oracle owns what setup may change in a project, checked on every project file after each step.
 *
 * ```ts
 * plan({ bundles: ["lint"] }); // → adds lint's rule, ignored paths, check and guide
 * edit({ ignore: "local" }); // → the project adds its own ignored path
 * plan({ bundles: [] }); // → removes what lint added, keeps "local"
 * ```
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Schema } from "effect";
import * as fc from "fast-check";

import { encodeJson } from "../../../../tests/shared/assertions.ts";
import { withProject, type Bundle, type Project, type Selection } from "./project-fixtures.ts";

const Config = Schema.Struct({
  name: Schema.String,
  rules: Schema.Record(Schema.String, Schema.String),
  ignore: Schema.optionalKey(Schema.Array(Schema.String)),
  check: Schema.String,
});
type Config = typeof Config.Type;
const readConfig = Schema.decodeSync(Schema.fromJsonString(Config));
interface ListEdit {
  readonly type: "add" | "remove";
  readonly to: "ignore" | "check";
  readonly item: string;
}
/** `null` deletes the rule or guide. */
interface ValueEdit<Type extends "rule" | "guide"> {
  readonly type: Type;
  readonly id: Bundle;
  readonly value: string | null;
}
type Step =
  | ({ readonly type: "setup" } & Selection)
  | ListEdit
  | ValueEdit<"rule">
  | ValueEdit<"guide">;

const initial: Config = { name: "app", rules: { local: "on" }, check: "build" };
const steps = (check: string) => (check === "" ? [] : check.split(" && "));

function editList(items: readonly string[], { type, item }: ListEdit) {
  if (type === "remove") {
    return items.filter((other) => other !== item);
  }
  return items.includes(item) ? items : [...items, item];
}
function editConfig(config: Config, edit: ListEdit | ValueEdit<"rule">): Config {
  if (edit.type === "rule") {
    const { [edit.id]: _old, ...rules } = config.rules;
    return {
      ...config,
      rules: edit.value === null ? rules : { ...rules, [edit.id]: edit.value },
    };
  }
  if (edit.to === "check") {
    return { ...config, check: editList(steps(config.check), edit).join(" && ") };
  }
  if (config.ignore === undefined && edit.type === "remove") {
    return config;
  }
  return { ...config, ignore: editList(config.ignore ?? [], edit) };
}

interface Outcome {
  readonly blocked: boolean;
  readonly project: Project;
}

/** A list remembers which items setup added and whether setup created it. */
interface List {
  items: readonly string[] | undefined;
  added: readonly string[];
  created: boolean;
}
function setupList(list: List, required: readonly string[]): List {
  let items = list.items?.filter((item) => !list.added.includes(item));
  if (list.created && items?.length === 0) {
    items = undefined;
  }
  if (required.length === 0) {
    return { items, added: [], created: false };
  }
  const added = [...new Set(required)].filter((item) => items?.includes(item) !== true);
  return {
    items: [...(items ?? []), ...added],
    added,
    created: list.created || items === undefined,
  };
}
const without = (values: Readonly<Record<string, string>>, key: string) =>
  Object.fromEntries(Object.entries(values).filter(([other]) => other !== key));

function expectedOutcomes(history: readonly Step[]): Outcome[] {
  let config = initial;
  let guides: Readonly<Record<string, string>> = {};
  let selected: readonly Bundle[] = [];
  let ignore: List = { items: undefined, added: [], created: false };
  let check: List = { items: ["build"], added: [], created: false };
  const setup = ({ bundles, revision }: Selection) => {
    const texts = bundles.toSorted().map((id) => `${id}-${revision}`);
    const nextCheck = setupList({ ...check, items: steps(config.check) }, texts);
    const positions = texts.map((text) => nextCheck.items?.indexOf(text) ?? -1);
    if (positions.some((position, index) => position < (positions[index - 1] ?? 0))) {
      return true;
    }
    check = nextCheck;
    ignore = setupList(
      { ...ignore, items: config.ignore },
      texts.flatMap((text) => ["dist", text]),
    );
    let { rules } = config;
    if (selected.includes("lint")) {
      rules = without(rules, "lint");
      guides = without(guides, "docs/lint.md");
    }
    if (bundles.includes("lint")) {
      rules = { ...rules, lint: `lint-${revision}` };
      guides = { ...guides, "docs/lint.md": `lint-${revision}` };
    }
    if (bundles.includes("format")) {
      rules = { format: `format-${revision}`, ...rules };
      guides = { "docs/format.md": `format-${revision}`, ...guides };
    }
    const { ignore: _old, ...rest } = config;
    config = {
      ...rest,
      rules,
      ...(ignore.items === undefined ? {} : { ignore: ignore.items }),
      check: (check.items ?? []).join(" && "),
    };
    selected = bundles;
    return false;
  };
  return history.map((step) => {
    let blocked = false;
    if (step.type === "setup") {
      blocked = setup(step);
    } else if (step.type === "guide") {
      const file = `docs/${step.id}.md`;
      guides = step.value === null ? without(guides, file) : { ...guides, [file]: step.value };
    } else {
      config = editConfig(config, step);
    }
    return { blocked, project: { "config.json": { ...config }, ...guides } };
  });
}

const id = fc.constantFrom<Bundle[]>("format", "lint");
const custom = fc.constantFrom("project", null);
const item = fc.constantFrom("local", "dist", "lint-1", "format-2");

oracleProperty<Step[], Outcome[]>({
  id: "setup.ownership",
  owns: [
    "src/modules/planning/lib/composition.ts",
    "src/modules/planning/lib/json-composition.ts",
    "src/modules/planning/lib/planning.ts",
    "src/modules/planning/lib/sequences.ts",
  ],
  law: {
    statement:
      "Setup changes only what the selected bundles own. Managed content matches the selection and is removed with it, seeded content is created only when absent and then left alone, and everything else stays as the project wrote it. If the order of the project's commands makes that impossible, setup changes nothing.",
    authority:
      "README.md, Rerun, update, or remove; docs/customize-policy.md, Declare file ownership and Command chains",
    limits:
      "Two bundles from one source at two revisions, up to 12 steps. Covers JSON fields, append-unique arrays, command chains and whole files. The project never duplicates an item within a list.",
  },
  histories: {
    arbitrary: fc.array(
      fc.oneof(
        fc.record({
          type: fc.constant("setup" as const),
          bundles: fc.shuffledSubarray<Bundle>(["format", "lint"]),
          revision: fc.constantFrom(1 as const, 2 as const),
        }),
        fc.record({ type: fc.constant("rule" as const), id, value: custom }),
        fc.record({ type: fc.constant("guide" as const), id, value: custom }),
        fc.record({
          type: fc.constantFrom("add" as const, "remove" as const),
          to: fc.constantFrom("ignore" as const, "check" as const),
          item,
        }),
      ),
      { maxLength: 12 },
    ),
    runs: 100,
    fixedSeeds: [1],
    fixed: [
      {
        name: "the project runs lint before format",
        history: [
          { type: "add", to: "check", item: "lint-1" },
          { type: "setup", bundles: ["lint", "format"], revision: 1 },
        ],
      },
      {
        name: "customize, update and remove both bundles",
        history: [
          { type: "add", to: "ignore", item: "dist" },
          { type: "setup", bundles: ["lint", "format"], revision: 1 },
          { type: "rule", id: "format", value: "project" },
          { type: "rule", id: "lint", value: "project" },
          { type: "add", to: "check", item: "local" },
          { type: "setup", bundles: ["format", "lint"], revision: 2 },
          { type: "guide", id: "lint", value: "project" },
          { type: "setup", bundles: ["format"], revision: 2 },
          { type: "setup", bundles: [], revision: 2 },
        ],
      },
      {
        name: "empty a list the project created",
        history: [
          { type: "add", to: "ignore", item: "local" },
          { type: "setup", bundles: ["lint"], revision: 1 },
          { type: "remove", to: "ignore", item: "local" },
          { type: "setup", bundles: [], revision: 1 },
        ],
      },
      {
        name: "remove a list setup created",
        history: [
          { type: "setup", bundles: ["lint"], revision: 1 },
          { type: "setup", bundles: [], revision: 1 },
        ],
      },
    ],
  },
  model: expectedOutcomes,
  driver: async (history, observe) =>
    await withProject(
      { "config.json": encodeJson(initial) },
      async ({ root, plan, apply, read }) => {
        for (const step of history) {
          let blocked = false;
          if (step.type === "setup") {
            const saved = await plan(step);
            blocked = saved === "blocked";
            if (!blocked) {
              await apply(saved);
            }
          } else if (step.type === "guide") {
            const file = path.join(root, `docs/${step.id}.md`);
            await fs.mkdir(path.dirname(file), { recursive: true });
            await (step.value === null
              ? fs.rm(file, { force: true })
              : fs.writeFile(file, step.value));
          } else {
            const file = path.join(root, "config.json");
            const config = readConfig(await fs.readFile(file, "utf8"));
            await fs.writeFile(file, encodeJson(editConfig(config, step)));
          }
          observe("project", { blocked, project: await read() });
        }
      },
    ),
  check: (_history, trace, expected) =>
    differs(
      "project",
      "ownership",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "removal deletes the project's own check",
      law: "ownership",
      history: { fixed: "remove a list setup created" },
      corrupt: ([first, ..._rest]) => [
        ...(first === undefined ? [] : [first]),
        {
          checkpoint: "project",
          value: { blocked: false, project: { "config.json": { ...initial, check: "" } } },
        },
      ],
    },
  ],
});
