/** Portable relative names; never interpret Windows paths on POSIX. */
export function safePath(value: string): boolean {
  return (
    value.length > 0 &&
    // oxlint-disable-next-line no-control-regex -- Portable paths must reject control characters.
    !/[\\:<>"|?*\x00-\x1f\x7f]/.test(value) &&
    value
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part !== "." &&
          part !== ".." &&
          !/[. ]$/.test(part) &&
          !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
          ![".git", "node_modules"].includes(part.toLowerCase()),
      )
  );
}
