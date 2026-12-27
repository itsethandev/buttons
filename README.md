# Buttons

**Pick the bundles that fit your project and fasten them together.**

Buttons is a CLI that sets up and maintains your choice of linting, formatting, contributor guides, and other shared conventions from one or more GitHub repositories.

## Requirements

Run Buttons with Node.js 22.19 or newer, npm and Git. The target can be any directory, including an empty one. Buttons writes files only. If a bundle declares dependencies, install them using the project's normal workflow.

## Add policy sources

From the target directory, in a terminal:

```sh
npx --yes 'ItsEthanDev/buttons' source add ItsEthanDev/buttons
npx --yes 'ItsEthanDev/buttons' source add another/policies
```

The first repository reference selects the executable; the `source add` argument selects a policy source. They need not be the same repository.

Choose bundles with Space and Enter. Sources contain ordinary bundles under `policy/`, with no mandatory baseline. Required bundles are included automatically and explained before application. Review the combined plan and approve it before any project changes.

Setup saves source identities, exact policy commits, explicit bundle selections, non-secret answers, and ownership of merged items in `.buttons.json`. Commit this file for pinned reruns. Deleting it does not remove previously generated files or scripts.

If your bundles include guides, start at `.buttons/README.md`. Commit the index and guides with `.buttons.json` so contributors and agents can read them without running Buttons. Setup restores deleted guides and updates them when the selected policies change.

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

Sources are cached by repository and commit under `$XDG_CACHE_HOME/buttons/policies` (default `~/.cache/buttons/policies`). Pinned reruns use cached content or fetch that exact commit, never a newer substitute.

Policy declares ownership explicitly: seeded files and fields are created only if absent and left behind on removal; composed fields can be seeded or policy-managed; replacement files are managed in full and proposed for deletion on removal. Direct edits within managed content may be overwritten. Inspect the Git diff and restore exceptions as needed. No override file or edit tracking is required.

Application is not transactional. Failures leave completed changes in place and report partial state. Buttons records what an attempt will add to `.buttons.json` before changing other files, then saves the new selection after they all succeed. A fresh plan can therefore finish the work, and removal still finds what a failed attempt added. Inspect failures and build a fresh plan before retrying.

For unattended use, see [headless setup](docs/headless.md). For policy authoring, see [customize policy](docs/customize-policy.md).

## Set up with an AI agent

Give your AI agent this prompt. Replace or extend the policy source repository if you use other policies.

```text
Set up policies from ItsEthanDev/buttons in this project.

1. Read the upstream documentation:
   https://github.com/ItsEthanDev/buttons/blob/main/README.md
   https://github.com/ItsEthanDev/buttons/blob/main/docs/headless.md
2. Run `buttons source inspect <owner/repo> --json` as documented in the headless guide to discover available bundles and required inputs. Use the exact commit returned for each source.
3. Inspect the project's contribution guidance, package manager, scripts, configs and .buttons.json. Match bundles to the existing stack. Preserve equivalent checks and local exceptions. Ask before migrating established conventions or updating a pinned revision.
4. Explain the available automations and ask which ones I want. Ask for any required setup inputs you cannot infer. Do not supply secrets as answers.
5. Create a combined plan using the documented headless workflow. Review overlapping scripts, file replacements and removals with me. Apply only the approved plan.
6. Review the diff, including .buttons.json and any generated guides. If dependencies changed, install them using the project's normal workflow and review the lockfile. Verify the configured checks and report failures. Ask before reformatting or fixing unrelated code.
```

## Develop

Bun is the development package manager:

```sh
bun install --frozen-lockfile --ignore-scripts
node /absolute/path/to/buttons/bin/buttons.js source add author/policies
```

No build is needed. `src/cli.ts` defines the Effect CLI command tree and selects text or JSON output. See the [module catalog](src/modules/README.md) for workflow and presentation responsibilities.

Module tests are excluded from installed packages and generator fingerprints. Executable fingerprints exclude policy content because policy revisions are independent.

The authored `policy/` remains a normal source repository alongside the implementation; it does not provide a built-in default. Local uncommitted policy edits do not affect fetched policy revisions. Follow [project standards](STANDARDS.md) and [testing guidance](docs/testing.md).
