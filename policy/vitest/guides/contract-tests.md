# Include contract tests in CI

Use `*.contract.ts` or `*.contract.tsx` for the suite configured in `vitest.contract.config.ts`. For example, `checkout.contract.ts` checks the fields exposed to a checkout client:

```ts
import { expect, it } from "vitest";

import { quote } from "./checkout";

it("returns shipping and total in cents", () => {
  expect(quote({ subtotal: 5000 })).toEqual({ shipping: 0, total: 5000 });
});
```

Run `@@typescript:script-runner@@ test:contract` locally. `check:ci` and `test:all` include this suite; `test` does not. An empty contract suite fails CI.
