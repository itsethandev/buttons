import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.contract.{ts,tsx}"],
    environment: "node",
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
