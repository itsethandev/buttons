# Import through module entry points

Under `src/modules/`, files at a module's root are public. Only the module itself can import its implementation subdirectories. For example:

```text
src/modules/
  pricing/
    index.ts
    lib/
      shipping.ts
  checkout/
    lib/
      total.ts
```

In `pricing/index.ts`, expose the function that checkout needs:

```ts
export { shippingCost } from "./lib/shipping";
```

In `checkout/lib/total.ts`, import from the pricing root:

```ts
import { shippingCost } from "../../pricing/index";

export function total(subtotal: number): number {
  return subtotal + shippingCost(subtotal);
}
```

`../../pricing/lib/shipping` crosses the boundary. The same restriction applies to callers outside `src/modules/`. Check both rules with `@@typescript:script-runner@@ lint:deps`.
