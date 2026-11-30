import { stripVTControlCharacters, styleText } from "node:util";

import * as clack from "@clack/prompts";

import type { BundleNote } from "../../planning/index.ts";

/** Render bundle-authored follow-up text without interpreting arbitrary terminal escapes. */
export function showBundleNotes(notes: readonly BundleNote[], boxed = process.stdout.isTTY): void {
  for (const note of notes) {
    const name = stripVTControlCharacters(note.name);
    const message = stripVTControlCharacters(note.message);
    if (boxed) {
      clack.note(
        message.replace(/\*\*([^*]+)\*\*/g, (_match, text: string) => styleText("bold", text)),
        styleText(["cyan", "bold"], name),
        { withGuide: false },
      );
    } else {
      console.log(`\n${name}\n${message.replace(/\*\*([^*]+)\*\*/g, "$1")}`);
    }
  }
}
