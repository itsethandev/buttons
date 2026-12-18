# Keep integration tests manual

Use `*.integration.test.ts` or `*.integration.test.tsx`. The integration config selects `**/*.integration.test.{ts,tsx}`. For example, `checkout.integration.test.ts`:

```ts
import { expect, it } from "vitest";

import { createOrder, readOrder } from "./orders";

it("stores the shipping charge with the order", async () => {
  const id = await createOrder({ subtotal: 5000 });
  expect(await readOrder(id)).toMatchObject({ shipping: 0 });
});
```

Run `@@typescript:script-runner@@ test:integration` or `@@typescript:script-runner@@ test:all`. The seeded `vitest.integration.config.ts` runs files serially with 30-second test and hook timeouts. `check:ci` omits this suite.

If your project still uses `*.integration.ts`, [update the unit exclusions](unit-tests.md#updating-an-existing-project) before changing the integration config and filenames.
