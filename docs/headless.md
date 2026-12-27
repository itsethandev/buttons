# Headless setup

Run from the target directory. No terminal or prompts are needed.

## Discover exact policy revisions

```sh
npx --yes 'ItsEthanDev/buttons' source inspect author/policies --json
```

The result contains the canonical repository identity, resolved commit, and bundle IDs, descriptions, visibility, dependencies, activation rules and input declarations. Repeat for each source. Omit hidden bundles from explicit selections.

After resolving dependencies, check each [automatic integration](customize-policy.md#automatic-integrations). If every bundle in `activateWhen.all` is present in that source, supply the integration's active answers under its own ID. For example, selecting `bun` and `vercel` activates `bun-vercel`, so include `"bun-vercel": {"enabled": true}` in `answers` to seed the Bun runtime.

## Declare selections and answers

Create `setup.json` using the [setup configuration schema](../schemas/setup.schema.json) and the full commit returned by discovery:

```json
{
  "schemaVersion": 2,
  "sources": [
    {
      "repository": "author/policies",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "bundles": ["checks"],
      "answers": { "checks": { "runner": "bun run", "enabled": true, "tools": ["lint"] } }
    }
  ]
}
```

The commit above is illustrative; replace it with the discovered commit. Add another source object to mix repositories. Repository identities must be lowercase and unique. Empty bundle arrays mean no explicit selections; there is no implicit baseline. Dependencies are resolved within each source's pinned revision.

Answers are source-local maps of bundle ID to input ID to typed value, for example `"answers": {"styles": {"stylesheet": "src/app.css"}}`. Supply every active input for selected bundles and dependencies, even when setup would suggest a default or skip the prompt. Omit inputs whose `when` condition is false. For `choice`, supply an exact string from the input's `options`. For `multiselect`, supply an array of distinct options. Use `[]` only when `allowEmpty` is true. Unknown, inactive, deselected, missing, or invalid answers fail planning. Answers and plans are not secret storage.

You can use `.buttons.json` directly as the config. Buttons reads ownership from the target directory's `.buttons.json` even when using a separate config.

## Review and apply one combined plan

```sh
npx --yes 'ItsEthanDev/buttons' plan --config /tmp/setup.json --out /tmp/setup.plan.json
npx --yes 'ItsEthanDev/buttons' apply /tmp/setup.plan.json --json
```

Planning writes only the plan artifact, which must not already exist. Source fetching may populate the CLI cache; it does not modify the target. The plan combines all sources, their exact revisions, resolved answers, dependency explanations in file reasons, and proposed changes. Conflicts or unresolved selections block the entire plan.

Relative paths resolve from the current directory; config/output locations do not select the target. Plans record the target's absolute path, so apply may run elsewhere.

Plans are local, short-lived artifacts containing exact file contents. Review them and do not apply untrusted plans. Changed observed target files or executable runtime require a fresh plan. Pin both executable invocations to the same `ItsEthanDev/buttons#<full-commit-sha>` if needed. Policy commits are separately pinned in the config. Apply does not fetch newer policy.

Application writes the reviewed files, then saves selections, pins and ownership. Failures retain completed work and leave a `pending` entry in `.buttons.json`, which the next successful application clears. Inspect the report and create a fresh plan to retry.

For headless updates, discover new commits and replace the intended source commits in the config. Preserve or explicitly revise bundle selections; removed or dependency-only selected IDs fail rather than silently disappear. To remove a source, omit it from the config; cleanup uses the previous saved source revisions. Never delete seeded project content as part of this cleanup.

Add `--json` to `source inspect`, `plan`, or `apply` for a single JSON result on stdout or a structured command error on stderr. Invalid arguments and missing flags use the CLI's normal usage diagnostics even with `--json`. Commands exit with 0 on success and 1 on failure.

Application reports list completed and incomplete file operations. Successful reports include saved bundle completion notes in `notes`, with `bundle`, `name`, and original `message` text for each entry; failed or declined reports have an empty list. Without `--json`, [completion notes](customize-policy.md#completion-notes) are printed as text after the summary.
