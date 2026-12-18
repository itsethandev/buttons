# Run the unit suite

The seeded `vitest.config.ts` runs `*.test.ts` and `*.test.tsx` in Node. It excludes `*.integration.test.*`, `*.contract.test.*` and `*.live.test.*` even when no other suite is enabled. Live-service tests require a separate, opt-in runner.

For example, `shipping.test.ts` tests the function exported by `shipping.ts`:

```ts
import { expect, it } from "vitest";

import { shippingCost } from "./shipping";

it("waives shipping at the free shipping threshold", () => {
  expect(shippingCost(5000)).toBe(0);
});
```

`@@typescript:script-runner@@ test` runs only `test:unit`. The `check:ci` chain includes `test:unit` directly. Use `@@typescript:script-runner@@ test:all` to run all configured suites.

## Updating an existing project

Buttons preserves existing Vitest configs. Before renaming tests, add the suite exclusions to `test.exclude` in `vitest.config.ts`. Keep any project-specific exclusions alongside Vitest's defaults:

```ts
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.test.{ts,tsx}"],
    exclude: [...configDefaults.exclude, "**/*.{integration,contract,live}.test.{ts,tsx}"],
  },
});
```

Update each enabled suite's `test.include` and its filenames together. Check `vitest list --filesOnly` and `vitest list --filesOnly --config <suite-config>` before running the suites.
