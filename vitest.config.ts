import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/modules/*/tests/*.test.ts", "tests/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.{integration,contract,live}.test.{ts,tsx}"],
  },
});
