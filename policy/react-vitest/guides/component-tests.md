# Use the React test setup

The unit suite defaults to Node. In `tests/checkout.test.tsx`, select `jsdom` for this file and import the seeded `tests/setup/react.ts` helper for DOM matchers and cleanup:

```tsx
// @vitest-environment jsdom
import "./setup/react";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { Checkout } from "../src/Checkout";

it("disables checkout for an empty cart", () => {
  render(<Checkout items={[]} />);
  expect(screen.getByRole("button", { name: "Checkout" })).toBeDisabled();
});
```

The `.test.tsx` suffix puts this file in `test:unit`. The environment directive changes where the test runs, not which suite runs it.
