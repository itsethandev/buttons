# Test through a module's public interface

The `tests-through-entrypoints` rule applies even to tests inside the module they exercise. A test in `src/modules/pricing/tests/` can import `../index` and helpers under `pricing/tests/`, but not `../lib/shipping`.

`src/modules/pricing/tests/shipping.test.ts`:

```ts
import { expect, it } from "vitest";

import { shippingCost } from "../index";

it("waives shipping at the free shipping threshold", () => {
  expect(shippingCost(5000)).toBe(0);
});
```

`@@typescript:script-runner@@ test:unit` runs the test. `@@typescript:script-runner@@ lint:deps` checks the import boundary. Both run in `check:ci`.
