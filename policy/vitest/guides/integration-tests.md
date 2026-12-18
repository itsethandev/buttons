# Keep integration tests manual

Name the file `checkout.integration.ts` or `checkout.integration.tsx`. A name like `checkout.integration.test.ts` matches the unit suite and runs in CI.

```ts
import { expect, it } from "vitest";

import { createOrder, readOrder } from "./orders";

it("stores the shipping charge with the order", async () => {
  const id = await createOrder({ subtotal: 5000 });
  expect(await readOrder(id)).toMatchObject({ shipping: 0 });
});
```

Run `@@typescript:script-runner@@ test:integration` or `@@typescript:script-runner@@ test:all`. The seeded `vitest.integration.config.ts` runs files serially with 30-second test and hook timeouts. `check:ci` omits this suite.
