// Runs under Bun; the Vitest worker and the CLI under test still run under Node.
declare const Bun: {
  spawn: (
    command: string[],
    options: {
      terminal: {
        cols: number;
        rows: number;
        data: (terminal: unknown, data: Uint8Array) => void;
        exit: () => void;
      };
    },
  ) => {
    readonly terminal: { write: (data: Buffer) => number; close: () => void };
    readonly exited: Promise<number>;
    kill: (signal: NodeJS.Signals) => void;
  };
};

const drained = Promise.withResolvers<undefined>();
const child = Bun.spawn(process.argv.slice(2), {
  terminal: {
    cols: 140,
    rows: 45,
    data: (_, data) => process.stdout.write(data),
    exit: () => drained.resolve(undefined),
  },
});

process.stdin.on("data", (data: Buffer) => child.terminal.write(data));
process.stdin.on("end", () => child.kill("SIGKILL"));
const [code] = await Promise.all([child.exited, drained.promise]);
process.exitCode = code;
process.stdin.pause();
child.terminal.close();
