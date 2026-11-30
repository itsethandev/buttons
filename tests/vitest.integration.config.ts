import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/modules/*/tests/*.integration.ts", "tests/*.integration.ts"],
    maxConcurrency: 1,
    fileParallelism: false,
  },
});
