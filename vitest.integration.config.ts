import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/modules/*/tests/*.integration.test.ts", "tests/*.integration.test.ts"],
    maxConcurrency: 1,
    fileParallelism: false,
  },
});
