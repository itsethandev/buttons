# Import through module entry points

Under `src/modules/`, files at a module's root are public. A module can expose multiple entry points, such as `index.ts` and `client.ts`. Keep private implementation in subdirectories such as `lib/`. Only the module itself can import those files.

Keep routes, generated files and UI primitives in the locations their tools require. A route can call a module through its public interface without moving into `src/modules/`.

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

## Place tests by what they cover

- Keep a module's tests, helpers and fixtures in `src/modules/<name>/tests/`. Tests can use their own helpers and the module's public entry points.
- Put cross-module acceptance tests, whole-CLI tests and packaging checks under the project's root `tests/` directory. Put fixtures shared across suites in `tests/shared/`.
- Production code must not import tests or test helpers.
