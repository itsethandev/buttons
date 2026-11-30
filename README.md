# Buttons

**Pick the bundles that fit your project and fasten them together.**

Buttons is a CLI that sets up and maintains your choice of linting, formatting, contributor guides, and other shared conventions from one or more GitHub repositories.

## Requirements

Node.js 22.19 or newer (including npm), Git, and the target project's package manager (npm, pnpm, Yarn, or Bun) on `PATH`.

Application runs the project's normal package-manager `install`, including lifecycle scripts and reruns with no configuration changes. The package manager owns dependency resolution and installation.

## Add policy sources

From the target directory containing `package.json`, in a terminal:

```sh
npx --yes 'ItsEthanDev/buttons' source add ItsEthanDev/buttons
npx --yes 'ItsEthanDev/buttons' source add another/policies
```

The first repository reference selects the executable; the `source add` argument selects a policy source. They need not be the same repository.

Choose bundles with Space and Enter. Sources contain ordinary bundles under `policy/`, with no mandatory baseline. Required bundles are included automatically and explained before application. Review the combined plan and approve it before any project changes or installation.

Setup saves source identities, exact policy commits, explicit bundle selections, and non-secret answers in `.buttons.json`. Commit this file for pinned reruns. Deleting it does not remove previously generated files or scripts.

## Rerun, update, or remove

```sh
# Edit selections across saved sources, using saved policy commits.
npx --yes 'ItsEthanDev/buttons' setup

# Review an update to one source or all sources.
npx --yes 'ItsEthanDev/buttons' source update author/policies
npx --yes 'ItsEthanDev/buttons' source update

# Review removal of a source and its managed contributions.
npx --yes 'ItsEthanDev/buttons' source remove author/policies
```

Run without a command to see help, or add `--help` to any command. If no sources are configured, `setup` explains how to add one; it does not select a default policy. Updating the executable does not update saved policy commits. For an immutable executable revision, append `#<full-commit-sha>` to the executable repository reference.

Sources are cached by repository and commit under `$XDG_CACHE_HOME/buttons/policies` (default `~/.cache/buttons/policies`). Pinned reruns use cached content or fetch that exact commit, never a newer substitute. Installation may still need network access.

Policy declares ownership explicitly: seeded files and fields are created only if absent and left behind on removal; composed fields can be seeded or policy-managed; replacement files are managed in full and proposed for deletion on removal. Direct edits within managed content may be overwritten. Inspect the Git diff and restore exceptions as needed. No override file or edit tracking is required.

Application is not transactional. Failures leave completed changes in place and report partial state. Source pins and answers are saved only after configuration and dependency installation succeed. Inspect failures and build a fresh plan before retrying.

For unattended use, see [headless setup](docs/headless.md). For policy authoring, see [customize policy](docs/customize-policy.md).

## Set up with an AI agent

Give your AI agent this prompt. Replace or extend the policy source repository if you use other policies.

```text
Set up policies from ItsEthanDev/buttons in this project.

1. Read the upstream documentation:
   https://github.com/ItsEthanDev/buttons/blob/main/README.md
   https://github.com/ItsEthanDev/buttons/blob/main/docs/headless.md
2. Run `buttons source inspect <owner/repo> --json` as documented in the headless guide to discover available bundles and required inputs. Use the exact commit returned for each source.
3. Inspect this project's code, dependencies, and existing configuration to determine which bundles apply. Ask me about anything you cannot determine.
4. Explain the available automations and ask which ones I want. Ask for any required setup inputs you cannot infer. Do not supply secrets as answers.
5. Create and review a combined setup plan, then apply the approved artifact using the documented headless workflow.
6. After setup succeeds, ask whether I want you to format the project and fix lint errors according to the newly added policies. Wait for my approval before making those fixes.
```

## Develop

Bun is the development package manager:

```sh
bun install --frozen-lockfile --ignore-scripts
node /absolute/path/to/buttons/bin/buttons.js source add author/policies
```

No build is needed. `src/cli.ts` defines the Effect CLI command tree. The workflows and terminal presentation live in six modules under `src/modules/`:

- `policy`: source fetching/cache, declarations, dependency graphs, inputs, and saved intent.
- `planning`: file/package composition, conflict detection, cleanup, and target snapshots.
- `application`: exact approved-plan application and package-manager operations.
- `setup`: interactive workflow and shared multi-source planning coordination.
- `terminal`: Effect prompts, plan previews, and outcome messages.
- `headless`: noninteractive source inspection, configuration, and saved-plan operations.

Module-root files are public entry points. Implementation lives in `lib/`, with module-owned tests in `tests/`. Cross-module callers and tests use public entry points, never another module's internals or test helpers. Module tests are excluded from installed packages and generator fingerprints. Executable fingerprints exclude policy content because policy revisions are independent.

The authored `policy/` remains a normal source repository alongside the implementation; it does not provide a built-in default. Local uncommitted policy edits do not affect fetched policy revisions. Follow [project standards](STANDARDS.md) and [testing guidance](docs/testing.md).
