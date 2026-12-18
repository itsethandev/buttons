import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.contract.test.{ts,tsx}"],
    environment: "node",
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
