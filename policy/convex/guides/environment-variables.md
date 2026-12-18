# Declare backend environment variables

The `@convex-dev/no-process-env` rule rejects `process.env` reads under `@@convex:functions-directory@@/`. Add validators to the app in `@@convex:functions-directory@@/convex.config.ts`:

```ts
import { defineApp } from "convex/server";
import { v } from "convex/values";

const app = defineApp({
  env: { SHIPPING_API_KEY: v.string() },
});

export default app;
```

Set the value in the Convex deployment. After `npx convex dev` regenerates the bindings, read the declared key from a file at the functions root:

```ts
import { env } from "./_generated/server";

const apiKey = env.SHIPPING_API_KEY;
```
