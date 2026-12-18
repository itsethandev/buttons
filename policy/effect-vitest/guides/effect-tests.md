# Run Effect programs in the unit suite

In `shipping.test.ts`, use the `it` export from the project's `@effect/vitest` dependency. Return the program to `it.effect`:

```ts
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { shippingQuote } from "./shipping";

it.effect("waives shipping for a qualifying order", () =>
  Effect.gen(function* () {
    const quote = yield* shippingQuote(5000);
    expect(quote.shipping).toBe(0);
  }),
);
```

The existing `test:unit` script discovers this file through `vitest.config.ts`.
