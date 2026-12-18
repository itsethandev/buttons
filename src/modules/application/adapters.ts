import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { Effect } from "effect";

import { selectionFilename } from "../policy/index.ts";
import { OperationError, type ApplicationFileSystem } from "./operations.ts";

const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new OperationError({ detail: cause instanceof Error ? cause.message : String(cause) }),
  });

/** Native filesystem adapter. Selection writes publish complete bytes atomically.
 * Other failures retain observed effects; this adapter never rolls back or deletes directories. */
export function createNodeApplicationFileSystem(
  fileSystem: Pick<typeof fs, "mkdir" | "unlink" | "open" | "link" | "rename"> = fs,
): ApplicationFileSystem {
  return {
    createDirectory: (destination) =>
      io(async () => {
        await fileSystem.mkdir(destination);
      }),
    removeFile: (destination) => io(() => fileSystem.unlink(destination)),
    writeFile: (destination, state, create) =>
      path.basename(destination) === selectionFilename
        ? io(async () => {
            const temporary = `${destination}.${randomUUID()}.tmp`;
            const handle = await fileSystem.open(
              temporary,
              constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
              0o600,
            );
            try {
              try {
                await handle.writeFile(Buffer.from(state.base64, "base64"));
                await handle.chmod(state.mode);
              } finally {
                await handle.close();
              }
              if (create) {
                await fileSystem.link(temporary, destination);
              } else {
                await fileSystem.rename(temporary, destination);
              }
            } finally {
              await fileSystem.unlink(temporary).catch((cause: unknown) => {
                if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) {
                  throw cause;
                }
              });
            }
          })
        : Effect.acquireUseRelease(
            io(() =>
              fileSystem.open(
                destination,
                constants.O_WRONLY |
                  constants.O_NOFOLLOW |
                  (create ? constants.O_CREAT | constants.O_EXCL : 0),
                state.mode,
              ),
            ),
            (handle) =>
              io(async () => {
                if (!(await handle.stat()).isFile()) {
                  throw new Error("Expected a regular file");
                }
                await handle.truncate(0);
                await handle.writeFile(Buffer.from(state.base64, "base64"));
                await handle.chmod(state.mode);
              }),
            (handle) => io(() => handle.close()),
          ),
  };
}
export const nodeApplicationFileSystem = createNodeApplicationFileSystem();
