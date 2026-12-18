# Include contract tests in CI

`vitest.contract.config.ts` selects `**/*.contract.test.{ts,tsx}`. For example, `checkout.contract.test.ts` checks the fields exposed to a checkout client:

```ts
import { expect, it } from "vitest";

import { quote } from "./checkout";

it("returns shipping and total in cents", () => {
  expect(quote({ subtotal: 5000 })).toEqual({ shipping: 0, total: 5000 });
});
```

Run `@@typescript:script-runner@@ test:contract` locally. `check:ci` and `test:all` include this suite; `test` does not. An empty contract suite fails CI.

If your project still uses `*.contract.ts`, [update the unit exclusions](unit-tests.md#updating-an-existing-project) before changing the contract config and filenames.
