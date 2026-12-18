# Select the Convex test environment

For a backend unit test such as `@@convex:functions-directory@@/orders.test.ts`, select the Edge Runtime in the file. The rest of `test:unit` keeps its default Node environment.

```ts
// @vitest-environment edge-runtime
/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, it } from "vitest";

import { api } from "./_generated/api";
import schema from "./schema";

it("starts with no open orders", async () => {
  const t = convexTest(schema, import.meta.glob("./**/*.*s"));
  expect(await t.query(api.orders.listOpen, {})).toEqual([]);
});
```

The module glob is relative to this test file at the functions root. It includes the project's generated modules even when the functions directory is customized.
