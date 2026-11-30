# Testing

## Test what, not how

Write test names and assertions as requirements. Exercise code paths through interface seams: the points where callers interact with a module. Assert observable results and effects, not private helpers, internal call sequences, or implementation structure.

Prune tests that only lock down implementation details. If they protect a real requirement, move that coverage to a better interface seam. Refactoring behind an unchanged interface should not require rewriting tests.

Place module-owned tests and helpers in `src/modules/<name>/tests/`. Test through public module-root entry points, not `lib/`, and do not import another module's test helpers. Keep shared test-owned fixtures in `tests/shared/`. Place whole-CLI, cross-module acceptance, and packaging checks under `tests/`.

`bun run test` runs Vitest on Node and discovers colocated `*.test.ts` files and repository-level acceptance tests. Slower `*.integration.ts` suites run through the explicit commands below. Module tests and fixtures must not ship in the installed package or affect saved-plan generator identity.

Use plain Vitest for pure assertions and process-level tests. Use [`it.effect` from `@effect/vitest`](https://effect.website/docs/v4/api/vitest) to run Effect test bodies with a per-test scope and test services. Use `it.live` only when an Effect test needs live services, and share layers only when tests can safely share their state.

## Keep policy independent

Test the CLI, not the shipped policy's opinions. A compatible change to `policy/` must not require test changes.

Use fixed, test-owned example policies and isolated target projects for behavioral tests. Do not refresh reference fixtures from the shipped policy to follow its changes. Assert discovery, validation, composition, application, scripts, conflicts, reruns, deselection, and dependency handling—not the shipped policy's chosen rules, diagnostics, formatting, or tool versions.

Tool compatibility tests may execute fixed reference configurations. Packaging tests may check that policy files ship unchanged without prescribing their contents. Temporary verification of a policy edit must not become a permanent policy assertion.

## Run checks

Run the relevant checks with Bun. Vitest also requires Node.js 22.12+ on the 22 release line, Node.js 24, or Node.js 26+. This requirement applies to tests, not to the installed CLI.

| Command                 | Coverage                                                |
| ----------------------- | ------------------------------------------------------- |
| `bun run test`          | CLI contracts using test-owned fixtures                 |
| `bun run typecheck`     | Source and test types                                   |
| `bun run test:managers` | Real package-manager behavior                           |
| `bun run test:policy`   | CLI/tool compatibility using the fixed reference policy |
| `bun run test:cli`      | Interactive terminal behavior                           |
| `bun run test:package`  | Packaged CLI and runtime assets                         |

Integration checks use temporary projects; some install dependencies. Keep effects isolated and inspect dependency lifecycle hooks before allowing them to execute.
