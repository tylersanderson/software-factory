# Configuration reference

Software Factory uses `.factory/config.json` as the thin project adapter. The file is project-owned and committed. Run `software-factory sync` after changing it so `.factory/context.md` and managed assets reflect the change.

## Minimal example

```json
{
  "schemaVersion": 1,
  "baseBranch": "main",
  "verifyCommand": "npm run verify"
}
```

Missing optional fields use safe defaults. `verifyCommand` is required by `doctor` for a project to be considered ready.

## Fields

### `schemaVersion` — required

Must currently be `1`. This allows future migrations to be explicit.

### `baseBranch`

Default: `main`

The protected integration branch. The guard blocks direct commits and pushes to this branch. Worktrees are created from `origin/<baseBranch>` when available, falling back to the local branch.

Use GitHub branch protection too; the local guard is not a complete security control.

### `verifyCommand`

Default: empty

The canonical verification command agents must run before opening a factory PR, for example:

- `npm run verify`
- `make verify`
- `./scripts/verify`
- `pytest && npm test`

The command is executed by agents, not continuously validated by the CLI. `doctor` only checks that it is configured.

### `verificationGuidance`

Default: `[]`

Project-specific instructions rendered into `.factory/context.md`, such as when broader end-to-end tests are required.

### `projectDocs`

Default: `["AGENTS.md"]`

Documents agents should read before implementation. Use this for architecture rules, style guides, test guidance, and domain constraints. Do not duplicate the entire repository in this list.

### `worktree.copyFiles`

Default: `[]`

Template files copied from the primary checkout into new worktrees:

```json
{
  "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }]
}
```

Rules:

- paths must stay inside their respective checkout;
- symlinked sources are rejected;
- `ifMissing: true` preserves an existing destination;
- do not copy real secret files. This feature is for safe templates.

### `worktree.setupCommands`

Default: `[]`

Commands run inside newly created issue worktrees when their conditions match:

```json
{
  "setupCommands": [
    {
      "command": "npm ci",
      "ifFileExists": "package-lock.json",
      "ifMissing": "node_modules"
    }
  ]
}
```

Both conditions are optional; when both are present both must pass. These commands are project-trusted configuration and may execute arbitrary code.

### `worktree.prSetup`

Default: `never`

Controls whether setup commands and configured copyFiles are applied in PR worktrees:

- `never` — safest default; always skip;
- `trusted-authors` — run only when the PR author login is listed in `trustedPrAuthors`;
- `always` — run for every PR; dangerous for public repositories.

Even `trusted-authors` is not risk-free: a compromised dependency or account can still execute code through package lifecycle scripts. Containerized isolation is preferable for high-risk public repositories.

### `worktree.trustedPrAuthors`

Default: `[]`

Exact GitHub author logins allowed by `trusted-authors`. GitHub surfaces some app identities differently depending on API context; for Dependabot, include both forms if you intentionally trust it:

```json
{ "trustedPrAuthors": ["app/dependabot", "dependabot[bot]"] }
```

### `risk.label` and `risk.paths`

Default label: `risk:high`; default paths: `[]`

High-risk paths are rendered into project context and templates so agents know when explicit human review is required. Examples might include authentication, authorization, payment, database migration, security header, deployment, or cryptographic code.

### `maintenance.notesPath`

Default: unset

A project-owned markdown file containing dependency-specific or maintenance-specific gotchas for `/factory-triage`. This keeps project knowledge out of the generic packaged skill.

### `review.required` and `review.skill`

Defaults: `required: true`, `skill: "factory-review"`

Controls whether generated context tells agents to run independent review before opening PRs. Keep this enabled unless you have a strong reason.

### `maxRepairCycles`

Default: `3`

Maximum verification/repair cycles before factory work escalates to `factory:needs-human`.

## Init-time detection

Interactive `software-factory init` offers safe detected defaults instead of silently requiring them:

- `.env.example` can be copied to `.env.local` in new issue worktrees;
- `package-lock.json` can enable an `npm ci` setup command when `node_modules` is missing.

`init --yes` accepts those detected defaults. Use `--no-copy-config` or `--no-setup-commands` for a noninteractive opt-out, or edit `.factory/config.json` afterward and run `software-factory sync`.

## Generated context

`software-factory sync` renders `.factory/context.md`. Agents read this file first. Do not edit it manually; edit config and sync again.

## Editor schema

The package ships `assets/schema/factory-config.schema.json`. You can reference it from compatible editors or copy the schema URL once the repository is public.
