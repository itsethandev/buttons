import { stripVTControlCharacters } from "node:util";

import type { BundleNote } from "../../planning/index.ts";

/** Render bundle-authored follow-up text without interpreting arbitrary terminal escapes. */
export function showBundleNotes(notes: readonly BundleNote[]): void {
  for (const note of notes) {
    const message = stripVTControlCharacters(note.message).replace(/\*\*([^*]+)\*\*/g, "$1");
    console.log(`\n${stripVTControlCharacters(note.name)}\n${message}`);
  }
}
