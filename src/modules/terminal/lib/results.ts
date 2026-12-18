import { stripVTControlCharacters } from "node:util";

import * as clack from "@clack/prompts";

import type { ApplicationReport } from "../../application/index.ts";
import type { SavedPlan } from "../../planning/index.ts";
import type { SourceInspection } from "../../setup/index.ts";
import { showBundleNotes } from "./notes.ts";
import { showPlan } from "./presentation.ts";

function showStatus(message: string, level: "info" | "success" = "info") {
  if (process.stdout.isTTY) {
    clack.log[level](message, { withGuide: false });
  } else {
    console.log(message);
  }
}

export function showSourceInspection(source: SourceInspection): void {
  showStatus(`Policy: ${source.repository}@${source.commit}`);
  if (source.bundles.length === 0) {
    console.log("No bundles available.");
  }
  for (const bundle of source.bundles) {
    const name = stripVTControlCharacters(bundle.name);
    const label =
      bundle.activateWhen === undefined
        ? name
        : `${name} (automatic: ${bundle.activateWhen.all.map((item) => item.selected).join(" + ")})`;
    console.log(
      `- ${bundle.id}: ${label}${bundle.hidden && bundle.activateWhen === undefined ? " (dependency only)" : ""}`,
    );
    console.log(`  ${stripVTControlCharacters(bundle.description)}`);
    if (bundle.requires.length > 0) {
      console.log(`  Requires: ${bundle.requires.join(", ")}`);
    }
    for (const input of bundle.inputs) {
      const type =
        "options" in input
          ? `${input.type}: ${input.options.map((value) => stripVTControlCharacters(value)).join(" | ")}`
          : input.type;
      console.log(`  Input ${input.id} (${type}): ${stripVTControlCharacters(input.prompt)}`);
    }
  }
}

export function showSavedPlan(result: {
  readonly saved: SavedPlan;
  readonly output: string;
}): void {
  const { saved, output } = result;
  showPlan(saved.plan);
  showStatus(`Plan saved: ${output}\nNo project configuration changed.`, "success");
}

export function showApplicationReport(report: ApplicationReport): void {
  showStatus(`Completed: ${report.completed.length} operations.`, "success");
  showBundleNotes(report.notes);
}
