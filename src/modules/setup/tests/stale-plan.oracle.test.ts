/*
 * This oracle owns whether a saved plan may still be applied, checked on the result and every
 * project file.
 *
 * ```ts
 * apply(plan); // → applied
 * edit("config.json"); // a file the plan read
 * apply(plan); // → refused, and nothing changes
 * ```
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";

import { withProject, type Project } from "./project-fixtures.ts";

const files = ["config.json", "docs/lint.md", "notes.txt"] as const;
interface Edit {
  readonly file: (typeof files)[number];
  /** `original` puts back what was there when the plan was saved. */
  readonly to: "original" | "edited" | "deleted" | "private";
}
interface Outcome {
  readonly result: string;
  readonly project: Project;
}

const original: Partial<Record<Edit["file"], string>> = {
  "config.json": '{"name":"app"}',
  "notes.txt": "original",
};
const edited: Record<Edit["file"], string> = {
  "config.json": '{"name":"edited"}',
  "docs/lint.md": "edited",
  "notes.txt": "edited",
};
const parsed = (content: string | undefined) => ({
  name: content === edited["config.json"] ? "edited" : "app",
});

oracleProperty<Edit[], Outcome[]>({
  id: "setup.stale-plan",
  owns: [
    "src/modules/application/lib/application.ts",
    "src/modules/planning/lib/target-snapshot.ts",
  ],
  law: {
    statement:
      "A saved plan applies only while every file it read is unchanged. Otherwise apply refuses it and changes nothing.",
    authority: "docs/headless.md, Review and apply one combined plan",
    limits:
      "One plan and up to 6 edits to three files: one the plan updates, one it creates and one it doesn't use. Changes made while apply is running are not covered.",
  },
  histories: {
    arbitrary: fc.array(
      fc.record({
        file: fc.constantFrom(...files),
        to: fc.constantFrom<Edit["to"][]>("original", "edited", "deleted", "private"),
      }),
      { maxLength: 6 },
    ),
    runs: 100,
    fixedSeeds: [1],
    fixed: [
      { name: "edit a file the plan updates", history: [{ file: "config.json", to: "edited" }] },
      {
        name: "restrict a file the plan updates",
        history: [{ file: "config.json", to: "private" }],
      },
      { name: "add a file the plan creates", history: [{ file: "docs/lint.md", to: "edited" }] },
      { name: "edit an unrelated file", history: [{ file: "notes.txt", to: "edited" }] },
      {
        name: "undo an edit",
        history: [
          { file: "config.json", to: "deleted" },
          { file: "config.json", to: "original" },
        ],
      },
    ],
  },
  model: (history) => {
    const content: Partial<Record<Edit["file"], string | undefined>> = { ...original };
    const restricted = new Set<string>();
    for (const { file, to } of history) {
      if (to === "private") {
        if (content[file] !== undefined) {
          restricted.add(file);
        }
        continue;
      }
      restricted.delete(file);
      content[file] = { original: original[file], edited: edited[file], deleted: undefined }[to];
    }
    const stale = (["config.json", "docs/lint.md"] as const).some(
      (file) => content[file] !== original[file] || restricted.has(file),
    );
    const { "config.json": config, "docs/lint.md": guide, "notes.txt": notes } = content;
    const unrelated = notes === undefined ? {} : { "notes.txt": notes };
    if (stale) {
      return [
        {
          result: "refused",
          project: {
            ...unrelated,
            ...(config === undefined ? {} : { "config.json": parsed(config) }),
            ...(guide === undefined ? {} : { "docs/lint.md": guide }),
          },
        },
      ];
    }
    return [
      {
        result: "applied",
        project: {
          ...unrelated,
          "config.json": {
            name: "app",
            rules: { lint: "lint-1" },
            ignore: ["dist", "lint-1"],
            check: "lint-1",
          },
          "docs/lint.md": "lint-1",
        },
      },
    ];
  },
  driver: async (history, observe) =>
    await withProject(
      { "config.json": '{"name":"app"}', "notes.txt": "original" },
      async ({ root, plan, apply, read }) => {
        const saved = await plan({ bundles: ["lint"], revision: 1 });
        for (const { file, to } of history) {
          const target = path.join(root, file);
          if (to === "private") {
            await fs.chmod(target, 0o600).catch(() => undefined);
            continue;
          }
          await fs.rm(target, { force: true });
          const content = to === "edited" ? edited[file] : original[file];
          if (to !== "deleted" && content !== undefined) {
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, content);
          }
        }
        observe("apply", { result: await apply(saved), project: await read() });
      },
    ),
  check: (_history, trace, expected) =>
    differs(
      "apply",
      "stale plans",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "apply overwrites an edit",
      law: "stale plans",
      history: { fixed: "edit a file the plan updates" },
      corrupt: () => [
        {
          checkpoint: "apply",
          value: {
            result: "applied",
            project: { "config.json": { name: "app" }, "notes.txt": "original" },
          },
        },
      ],
    },
  ],
});
