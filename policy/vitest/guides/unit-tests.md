# Run the unit suite

`vitest.config.ts` discovers `*.test.ts` and `*.test.tsx` in the Node environment. For example, `shipping.test.ts` tests the function exported by `shipping.ts`:

```ts
import { expect, it } from "vitest";

import { shippingCost } from "./shipping";

it("waives shipping at the free shipping threshold", () => {
  expect(shippingCost(5000)).toBe(0);
});
```

`@@typescript:script-runner@@ test` runs only `test:unit`. The `check:ci` chain includes `test:unit` directly. Use `@@typescript:script-runner@@ test:all` to run all configured suites.
