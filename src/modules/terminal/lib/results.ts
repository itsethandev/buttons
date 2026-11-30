import { stripVTControlCharacters } from "node:util";

import type { ApplicationReport } from "../../application/index.ts";
import type { SavedPlan } from "../../planning/index.ts";
import type { SourceInspection } from "../../setup/index.ts";
import { showBundleNotes } from "./notes.ts";
import { showPlan } from "./presentation.ts";

export function showSourceInspection(source: SourceInspection): void {
  console.log(`Policy: ${source.repository}@${source.commit}`);
  if (source.bundles.length === 0) {
    console.log("No bundles available.");
  }
  for (const bundle of source.bundles) {
    const name = stripVTControlCharacters(bundle.name);
    console.log(`- ${bundle.id}: ${name}${bundle.hidden ? " (dependency only)" : ""}`);
    console.log(`  ${stripVTControlCharacters(bundle.description)}`);
    if (bundle.requires.length > 0) {
      console.log(`  Requires: ${bundle.requires.join(", ")}`);
    }
    for (const input of bundle.inputs) {
      console.log(`  Input ${input.id} (${input.type}): ${stripVTControlCharacters(input.prompt)}`);
    }
  }
}

export function showSavedPlan(result: {
  readonly saved: SavedPlan;
  readonly output: string;
}): void {
  const { saved, output } = result;
  console.log(`Package manager: ${saved.manager}`);
  showPlan(saved.plan);
  console.log(
    `Plan saved: ${output}\nNo project configuration changed; no installation performed.`,
  );
}

export function showApplicationReport(report: ApplicationReport): void {
  console.log(
    `Completed: ${report.completed.length} operations; dependencies ${report.dependencyWork}.`,
  );
  showBundleNotes(report.notes);
}
