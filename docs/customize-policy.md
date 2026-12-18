# Author a policy repository

Create a GitHub repository with bundles directly under `policy/`.

```text
policy/
  typescript/
    bundle.json
    files/
      linter.json
  conventions/
    bundle.json
    files/
      CONTRIBUTING.md
```

Commit declarations and native UTF-8 files, then consume the repository:

```sh
npx --yes 'ItsEthanDev/buttons' source add YOUR-USERNAME/policies
```

Review new policy revisions with `source update`. Uncommitted edits and CLI upgrades do not change pinned policy content.

## Validate local changes

Run `buttons validate` from the policy repository root, or pass that root as `buttons validate path/to/repository`. Use the same command in a package script, pre-commit hook, or CI job.

Buttons checks `policy/`, including every hidden bundle and uncommitted edit. A missing `policy/` directory, no bundles, or any invalid bundle produces a nonzero exit status and diagnostics on stderr. Success exits `0`.

Validation does not fetch policy, write files, or run scripts. It checks whether Buttons can read the bundles, not whether a bundle selection works for a particular project.

## Declare bundles and dependencies

The [bundle schema](../schemas/bundle.schema.json) describes declaration fields. Each directory name is a stable lowercase hyphenated bundle ID. `name` and `description` are required display metadata. A directory rename changes identity. There is no root manifest or privileged baseline/category.

```json
{
  "name": "Project conventions",
  "description": "Starter contributor guidance and shared checks.",
  "requires": ["typescript"],
  "files": [
    {
      "source": "files/CONTRIBUTING.md",
      "target": "CONTRIBUTING.md",
      "operation": "seed"
    }
  ]
}
```

`requires` contains IDs from the same source revision, not repository references. Selecting a bundle includes transitive requirements. Missing bundles and cycles fail planning. Set `hidden: true` to prevent explicit selection.

### Automatic integrations

Use an integration when a combination of bundles needs its own inputs, files or notes. For a single conditional contribution, use `when` in the bundle that owns it.

```json
{
  "name": "Runtime on host",
  "description": "Configure the selected deployment runtime",
  "hidden": true,
  "activateWhen": { "all": [{ "selected": "runtime" }, { "selected": "host" }] },
  "note": "Check the runtime version before deploying."
}
```

Buttons resolves explicit selections and their dependencies first. It activates each hidden integration whose listed parents are all present in that source. List each parent once. Integrations can reference their parents' inputs like direct requirements. They cannot declare requirements, be required, or activate other integrations. The plan names the parents. Saved selections omit integrations, but saved answers include their active inputs.

Bundles declare policy tooling, not application libraries, frameworks, or compilers. Leave those prerequisites to the project. Extract shared bundles only for genuinely shared contributions.

Bundle directories contain only `bundle.json`, `files/` and `guides/`. No executable installers, symlinks, or code evaluation are supported. Package scripts are declared contributions and may execute later through the project's normal package-manager lifecycle; disclose their purpose in the bundle description.

### Convention guides

Use a guide to show how to follow a convention the bundle establishes. Name the relevant rule, file or script and demonstrate it with a project path or example. Leave framework tutorials to upstream documentation and general engineering advice to agent skills.

Declare each guide in `bundle.json`. Omit `when` to include it whenever the bundle is active.

```json
{
  "name": "Module boundaries",
  "description": "Show how callers use module entry points.",
  "requires": ["architecture"],
  "guides": [
    { "source": "guides/imports.md" },
    { "source": "guides/module-tests.md", "when": { "selected": "testing" } }
  ]
}
```

Use a lowercase hyphenated Markdown filename directly under `guides/`. Start the file with a static `# Title` for the index. The body can reference `choice` and `path` answers with `@@bundle:input@@` under the same dependency rules as file contributions. Guard uses of conditional answers with `when`.

Buttons installs each active guide at `.buttons/guides/<owner>/<repo>/<bundle>/<filename>` and links it from `.buttons/README.md`. Both use `replace` ownership. Removing the last active guide also removes the index. Ordinary `files` contributions can still target `.buttons/` and follow the usual conflict rules.

Successful runs with active guides include one completion note with `bundle: "buttons"` suggesting a link for `AGENTS.md` or `CONTRIBUTING.md`. Buttons leaves adding that link to the project.

### Completion notes

Declare an optional `note` in `bundle.json` for follow-up guidance:

```json
{
  "name": "Project conventions",
  "description": "Starter contributor guidance.",
  "note": "**NEXT STEP**\n\nReview CONTRIBUTING.md and fill in the project-specific guidance."
}
```

After successful application, bundle notes follow the completion summary. In a terminal, each note appears in a box titled with its bundle name. Required bundles' notes are included. Notes repeat on successful reruns, even when no configuration changes; write them so they remain accurate after the suggested work is done. Failed or declined applications do not emit completion notes.

Notes are informational text, not executable hooks. Terminal output preserves newlines and supports `**bold emphasis**`, not general Markdown. The CLI strips terminal escape sequences from note content and omits emphasis markers in plain-text output. Saved plans capture the original notes; JSON application results expose them as `notes` entries containing `bundle` (the source-qualified key), `name`, and `message`.

## Declare file ownership

Every file contribution declares `source`, `target`, and `operation`:

| Operation | Application                                        | Deselection or source removal                                   |
| --------- | -------------------------------------------------- | --------------------------------------------------------------- |
| `seed`    | Create only if absent; preserve existing bytes     | Leave behind as project-owned content                           |
| `replace` | Write the complete declared file                   | Propose deleting it if no selected bundle supplies it           |
| `compose` | Combine declared JSON fields using the rules below | Remove managed contributions; leave seeded and unrelated fields |

`source` must be under the bundle's `files/`; `target` is relative to the target project. Paths must not escape the project or traverse `.git`, `node_modules`, or symlinks. Buttons reserves the root `.buttons.json` for saved state. Set `executable: true` when the output needs executable permissions; source-file mode is not an ownership declaration.

For typed inputs or composition, declare `format: "json"` or `"jsonc"`. Composition requires an object document. Seed/replace can write other UTF-8 formats, including Markdown, YAML, shell hooks, and extensionless files. The CLI does not infer behavior from filenames.

Replace overwrites edits within its managed scope. Compose declares ownership per field. No output baseline or edit tracking is required. Use seed for documents intentionally handed off to the project. In particular, a project-owned module index should be seeded rather than replaced.

### JSON composition

Object keys combine recursively. Scalars are atomic; arrays are atomic unless a merge or indexed field is explicitly declared. Identical values with matching ownership and merge settings coalesce; incompatible contributions fail. There is no implicit array concatenation or source-order winner.

`defaultMode` sets ownership for contributed fields and defaults to `replace`. Every `fields` entry is an object keyed by a JSON Pointer. `mode` applies to the contributed subtree, and more-specific modes take precedence. A parent setting does not claim unrelated project fields. Pointers must exist in the contribution and can traverse object keys and zero-based array indexes. Array indexes use decimal digits without leading zeros. Escape `/` as `~1` and `~` as `~0`.

| Field mode | Application                                                                                             | Updates and removal                                    |
| ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `seed`     | Set only if the key is absent; preserve any existing value, including `false`, `null`, and empty values | Project-owned once present; do not update or remove it |
| `replace`  | Enforce the declared value within its scope                                                             | Update managed values and remove prior contributions   |

This example supplies overridable defaults except for one enforced rule:

```json
{
  "source": "files/linter.json",
  "target": ".linter.json",
  "operation": "compose",
  "format": "json",
  "defaultMode": "seed",
  "fields": {
    "/rules/example~1rule": { "mode": "replace" }
  }
}
```

Changing a managed field to `seed` preserves the current project value rather than deleting and reseeding it. Seeded defaults never update automatically. If a contributed child needs an object or array parent but the project has an incompatible value there, planning fails instead of overwriting the parent.

### Array merging

Declare array behavior in the same field object:

```json
{
  "source": "files/linter.json",
  "target": ".linter.json",
  "operation": "compose",
  "format": "json",
  "defaultMode": "seed",
  "fields": {
    "/ignorePatterns": {
      "mode": "replace",
      "merge": "append-unique"
    }
  }
}
```

`append-unique` requires `replace` mode, whether explicit or inherited. It makes the bundle's array items the managed scope, not the whole array. Unrelated project items remain; policy updates remove prior contributed items and append current items. Existing non-array project values cause a conflict.

Items append in deterministic dependency-first, then source-qualified lexical bundle order, skipping exact duplicates of existing items. Bundles contributing to the same array must declare the same merge and mode. Bundles contributing only other fields do not repeat that declaration.

Arrays are atomic unless a merge is declared on the array or a field is declared inside it. A pointer through an array makes that array compose by fixed position, not concatenation. Contributions must have matching lengths, and shared values at each position must be compatible. Existing non-array project values cause a conflict. Undeclared nested arrays remain atomic. Do not declare indexed fields inside an `append-unique` array: its item positions change during composition.

For example, combine a rule's allowlists without concatenating its severity/options tuple. Each contributing bundle declares:

```json
"fields": {
  "/rules/example/1/allow": { "merge": "append-unique" }
}
```

Its native configuration supplies:

```json
{
  "rules": {
    "example": ["error", { "allow": ["externalName"] }]
  }
}
```

Another bundle can contribute different allowed names with the same declaration and severity. Project-added names and unrelated options remain intact. Updates and removal subtract managed names without shifting tuple positions; positions needed to retain remaining content keep their existing surrounding values.

Buttons records the items it added in `.buttons.json` by their positions in the pinned policy contribution, independent of their positions in the project. Updates withdraw these items before adding missing ones. Pre-existing matches remain project-owned. Duplicating a managed item makes removal ambiguous and blocks planning. Buttons removes empty merged fields and parent containers only if it created them. Buttons rewrites `json` documents in a standard format. For `jsonc`, it edits changed values in place, preserving comments and formatting outside replaced or removed values.

### Explicit field replacement

For intentional incompatible values or ownership modes, a composing bundle can replace a selected ordinary contribution from the same source:

```json
{
  "source": "files/linter.json",
  "target": ".linter.json",
  "operation": "compose",
  "format": "json",
  "fields": {
    "/rules/example~1rule": {
      "mode": "replace",
      "replaces": "typescript"
    }
  }
}
```

The pointer must exist in both contributions. Replacement supersedes the target's value, ownership mode, and merge settings at that subtree. A `replace` contribution can explicitly supersede a `seed`; it does not win automatically. Even identical values conflict if their ownership modes differ without explicit replacement.

The target is a stable source-local bundle ID, not display text. Require the target bundle when the replacement relies on it. Cross-source replacement and replacement chains are unsupported; incompatible replacements of the same field conflict. Removing the replacement restores the target's declaration, not a historical project value. If the restored declaration is a seed, the current project value remains. Other sources still participate in conflict checks.

Overlapping complete-file operations must be compatible and identical, including seeds even when the target already exists. Different operations, composition declarations, case aliases, and file/directory destination overlaps fail before application.

### Command chains

Use `command-chain` on a string field in `replace` mode. For example, declare this file contribution:

```json
{
  "source": "files/package.json",
  "target": "package.json",
  "operation": "compose",
  "format": "json",
  "fields": {
    "/scripts/check": { "merge": "command-chain" }
  }
}
```

Supply the fragment in `files/package.json`:

```json
{
  "scripts": { "check": "oxlint && oxfmt --check" },
  "devDependencies": { "oxlint": "1.90.0", "oxfmt": "0.75.0" }
}
```

If `check` already contains `tsc && oxlint`, the result is `tsc && oxlint && oxfmt --check`. Removing the bundle leaves `tsc && oxlint`. Dependency versions are ordinary managed fields. Buttons never runs the commands or installs packages.

Each step is a plain invocation. Use letters, digits, `_`, `.`, `/`, `:`, `@`, `+` or `-` in command names and arguments, and `=` in arguments. Separate steps with `&&`. Use a script file for quoting, expansion, pipes, redirection, comments or shell control flow. The target runner must support `&&` and the commands themselves.

As with arrays, project steps come first and bundles append missing steps in dependency order. A chain that cannot retain its declared order, repeats a step, or uses unsupported syntax blocks planning. Use `replaces` alongside `merge` to substitute a bundle's chain at its original position.

## Declare typed inputs

```json
{
  "inputs": [
    {
      "id": "stylesheet",
      "prompt": "Stylesheet path?",
      "type": "path",
      "default": "src/styles.css",
      "destination": {
        "file": ".linter.json",
        "field": ["settings", "stylesheet"]
      }
    }
  ]
}
```

Field input types are `string`, `number`, `boolean`, and `path`. Paths are safe project-relative POSIX paths; existence is not required. Destinations must already exist in this bundle's declared JSON/JSONC contribution; the declared format, not the filename, determines eligibility. Loading selected bundles validates destination fields and rejects overlaps before input enumeration or answer binding. Field paths use object keys and nonnegative array indexes. Discovery reads declarations only, not native file content.

Answers are scoped by repository, bundle ID, and input ID. Interactive mode suggests a valid saved answer, then a valid project value from `suggestFrom`, then the declared default; headless callers supply explicit answers even when defaults exist. Do not request secrets: answers are saved and appear in plans.

### Share a choice with dependent bundles

Declare a `choice` when a user should pick one of several literal strings. For example, the `typescript` bundle can ask once for a script runner:

```json
{
  "inputs": [
    {
      "id": "script-runner",
      "prompt": "Which command should run project scripts?",
      "type": "choice",
      "options": ["node --run", "bun run", "npm run", "pnpm run", "yarn run"],
      "default": "node --run"
    }
  ]
}
```

Use `@@typescript:script-runner@@` in that bundle's files or in a bundle that directly requires `typescript` from the same source. Buttons substitutes the chosen string in text files and JSON/JSONC string values before composition. For example, `"@@typescript:script-runner@@ lint"` becomes `"bun run lint"`. Choices have no `destination`. Keep options unique and valid for every place they appear. Free-form answers cannot be interpolated.

### Reuse answers and skip inactive contributions

For a bundle named `checks`, declare the controlling input before the questions it enables:

```json
{
  "inputs": [
    {
      "id": "folder",
      "type": "path",
      "prompt": "Source directory?",
      "suggestFrom": { "file": "project.json", "format": "json", "field": "/source" },
      "default": "src"
    },
    { "id": "enabled", "type": "boolean", "prompt": "Configure tools?", "default": true },
    {
      "id": "tools",
      "type": "multiselect",
      "prompt": "Which tools?",
      "options": ["lint", "format"],
      "default": ["lint"],
      "when": { "input": "enabled", "equals": true }
    }
  ],
  "files": [
    {
      "source": "files/config.json",
      "target": "@@checks:folder@@/config.json",
      "operation": "compose",
      "format": "jsonc",
      "fields": { "/tools": { "when": { "input": "enabled", "equals": true } } }
    }
  ],
  "notes": [
    { "message": "Install the selected tools.", "when": { "input": "enabled", "equals": true } }
  ]
}
```

In `files/config.json`, use placeholders instead of a `destination`:

```json
{
  "enabled": "@@checks:enabled@@",
  "tools": "@@checks:tools@@",
  "include": ["@@checks:folder@@/**/*.ts"]
}
```

A placeholder occupying a whole JSON value preserves the answer's type. A `multiselect` answer is an array of distinct options. Set `allowEmpty: true` to accept `[]`. Only `path` and `choice` can appear inside longer JSON strings. Only `choice` supports raw text substitution and command chains. Buttons substitutes values once, leaving JSON keys and comments alone. Only `path` can appear in `target`; the expanded path must be safe and cannot name `.buttons.json`.

In a non-executable text seed, use `@@checks:folder|json@@` where the language expects a JSON literal. For example, `const folder = @@checks:folder|json@@;` becomes `const folder = "src";`. The placeholder includes its own quotes for string answers. JSON encoding does not escape shell commands.

Use `when` on inputs, files, composed fields or `notes` entries. Use `{"input":"tools","contains":"lint"}` to check membership in a multiselect answer. Compare an earlier scalar input by ID or use `bundle:input` for a direct dependency from the same source. Guard every use of a conditional input. Inactive questions take no answer. When an answer changes, Buttons withdraws previously managed contributions at their old paths. It leaves seeded values and unrelated project files in place.

To make individual `command-chain` steps conditional, use `stepWhen` on the field. Keys must match the trimmed commands in the source file before placeholder substitution. For `build && lint`, this declaration always includes `build` and includes `lint` only when selected:

```json
{
  "/scripts/check": {
    "merge": "command-chain",
    "stepWhen": { "lint": { "input": "tools", "contains": "lint" } }
  }
}
```

If all steps are inactive, the bundle omits the field.

Use `{"selected":"runtime"}` or `{"notSelected":"runtime"}` anywhere a `when` or `stepWhen` condition is accepted. Combine selection and answer predicates in a nonempty `all` or `any` array, for example `{"all":[{"selected":"runtime"},{"input":"enabled","equals":true}]}`. Groups cannot nest. The older file property `unlessSelected` is equivalent to `when` with `notSelected`.

In text files, `@@runtime|selected@@` expands to `true` or `false`. In JSON or JSONC string values outside command chains, `@@runtime:directory|regex@@` escapes regular expression metacharacters in a path answer.

Set `ifExists: true` on a composed file to skip absent targets. To skip a seed when an alternate project file exists, use `unlessExists: "settings.ts"` with `operation: "compose"`, `defaultMode: "seed"` and no field overrides. All contributions to that target must specify the same alternate path.

`suggestFrom` reads a JSON Pointer from a project `json` or `jsonc` file. Add `ifPresent` to suggest a fixed value when the field exists, for example `"ifPresent": "build"` for `/references/0`. For a `choice` used only to seed a field, set `skipIfPresent` to a `{ "file": "...", "format": "json", "field": "/..." }` lookup. When the field exists and a suggestion is available, interactive setup accepts the suggestion without prompting. Headless plans always require explicit active answers.
