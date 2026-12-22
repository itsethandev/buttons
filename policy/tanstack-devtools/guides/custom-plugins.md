# Add a custom TanStack Devtools plugin

Keep each plugin's panel, presets, helpers, styles and tests together under `src/devtools/<name>/`. Use application modules through their public entry points. If both the app and a panel need the same logic, put it in the application module.

Register plugins in `src/devtools/index.ts`. For example, export `cartPlugin` from `src/devtools/cart/panel.tsx` and add it to the list:

```ts
import { cartPlugin } from "./cart/panel";

export const plugins = [cartPlugin];
```

The only application file that imports the registry is `src/routes/__root.tsx`. Use `import { plugins } from "../devtools"` there and render `<TanStackDevtools plugins={plugins} />` with `TanStackDevtools` from `@tanstack/react-devtools`. Keep individual plugin imports inside `src/devtools/`.

With `@tanstack/devtools-vite` configured, the default `removeDevtoolsOnBuild` setting removes the mount during builds. Skip extra environment guards. Keep plugin imports free of side effects so the bundler can drop unused code. Verify a distinctive panel label or preset is absent from the built assets.
