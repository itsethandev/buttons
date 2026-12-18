# Run browser tests manually

The seeded `playwright.config.ts` looks for `*.spec.ts`, `*.spec.tsx`, `*.spec.js` and `*.spec.jsx` under `@@playwright:test-directory@@`. For example, `@@playwright:test-directory@@/checkout.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("shows the order confirmation", async ({ page }) => {
  await page.goto("/checkout");
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByRole("heading", { name: "Order confirmed" })).toBeVisible();
});
```

The Playwright lint rules require awaited actions and web-first assertions. Use the visibility assertion instead of a fixed `waitForTimeout` delay.

Run `@@typescript:script-runner@@ test:e2e` or `@@typescript:script-runner@@ test:e2e:ui`. `test:all` includes browser tests; `check:ci` does not.
