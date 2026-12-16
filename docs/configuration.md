# Configuration reference

Software Factory uses `.factory/config.json` as the thin project adapter. The file is project-owned and committed. Run `software-factory sync` after changing it so `.factory/context.md` and managed assets reflect the change.

## Minimal example

```json
{
  "schemaVersion": 2,
  "baseBranch": "main",
  "verifyCommand": "npm run verify"
}
```

Missing optional fields use safe defaults. `verifyCommand` is required by `doctor` for a project to be considered ready.

## Fields

### `schemaVersion` — required

Must be `2`. Version 1 is not accepted because setup command semantics changed intentionally; see [migration.md](migration.md).

### `baseBranch`

Default: `main`

The protected integration branch. The guard blocks direct commits and pushes to this branch. Worktrees are created from `origin/<baseBranch>` when available, falling back to the local branch.

Use GitHub branch protection too; the local guard is accident prevention, not a complete security control.

### `verifyCommand`

Default: empty

The canonical verification command agents must run before opening a factory PR, for example `npm run verify`, `make verify`, or `./scripts/verify`.

The command is executed by agents, not continuously validated by the CLI. `doctor` only checks that it is configured.

### `verificationGuidance`

Default: `[]`

Project-specific instructions rendered into `.factory/context.md`, such as when broader end-to-end tests are required.

### `projectDocs`

Default: `["AGENTS.md"]`

Documents agents should read before implementation. Paths must be relative and stay inside the project.

### `worktree.copyFiles`

Default: `[]`

Template files copied from the trusted primary checkout into new issue worktrees:

```json
{
  "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }]
}
```

Rules:

- paths must be relative, stay inside their respective checkout, and must not use drive-prefixed or parent-traversal forms;
- symlinked source or destination path components are rejected;
- `ifMissing: true` preserves an existing destination;
- use only tracked, non-secret templates. The destination should be gitignored and must not be tracked;
- do not copy real `.env` files, credentials, or key material. Prefer non-secret local development values.

`doctor` warns when a source does not look like a reviewable template, appears to contain non-placeholder secret assignments, or when the destination is tracked/not ignored.

### `worktree.setupCommands`

Default: `[]`

Commands run inside newly created issue worktrees when their conditions match. Schema version 2 requires exactly one of two explicit forms.

Preferred structured form, launched without shell interpretation:

```json
{
  "setupCommands": [
    {
      "executable": "npm",
      "args": ["ci"],
      "ifFileExists": "package-lock.json",
      "ifMissing": "node_modules",
      "timeoutSeconds": 600,
      "passEnv": []
    }
  ]
}
```

Advanced explicit shell form:

```json
{
  "setupCommands": [
    {
      "shellCommand": "npm ci --ignore-scripts",
      "timeoutSeconds": 600
    }
  ]
}
```

Rules:

- `executable` may have an optional `args` string array;
- `shellCommand` is intentionally explicit and cannot be combined with `args`;
- `timeoutSeconds` is required to be an integer from 1 to 3600 and defaults to 600;
- `passEnv` contains exact environment variable names copied from the parent process. Avoid token/secret-like names unless absolutely necessary;
- setup commands receive a filtered environment rather than the full parent environment. Token-like variables, proxy variables, cloud credentials, and SSH agent state are omitted unless explicitly named in `passEnv`;
- matching `ifFileExists`/`ifMissing` paths must be relative and stay inside the worktree;
- setup failure output is truncated and best-effort redacted, but redaction is not a substitute for environment filtering.

These commands are project-trusted configuration and may execute arbitrary code. On Windows, `.cmd`/`.bat` shims are invoked through the command interpreter because Windows requires it; prefer direct executables where practical.

### `worktree.prCheckout`

Default: `trusted-authors`

Controls which PRs may be checked out into PR worktrees:

- `never` — disable PR worktree creation;
- `trusted-authors` — only exact GitHub author logins in `trustedPrAuthors`;
- `any-author` — allow any PR author, while still applying control-plane protections.

A user can explicitly approve an exception with `software-factory worktree create-pr <n> --allow-untrusted`. This flag is an operator-intent control, not cryptographic proof that approval came from a human; agents must never use it unless the user explicitly requested that exact action. It cannot override `prCheckout: "never"`.

PR checkout is also refused when the PR modifies control-plane files such as `.factory/**`, `.devin/**`, `.agents/**`, `.claude/**`, `.githooks/**`, nested `AGENTS.md`/`CLAUDE.md`, CI workflow files, or agent rule/settings files. After human review, `--allow-control-plane-changes` permits that specific checkout. If the changed-file metadata is incomplete, checkout fails closed for the same reason.

Checkout-controlled git hooks are incompatible with safe PR worktree creation. If `core.hooksPath` is relative or inside repository-controlled content (including the optional tracked `.githooks` configuration), `create-pr` refuses before checkout. Hook paths or individual hook symlinks resolving into repository-controlled content are also refused; every linked worktree belonging to the repository counts as repository-controlled content. The effective hook configuration is evaluated in the new linked-worktree context as well as the primary checkout so `includeIf` `gitdir`-conditional configuration cannot bypass validation. During the factory-controlled checkout operations themselves, git uses a temporary empty hooks directory so even trusted external hooks do not execute midway through creation. A genuine default `.git/hooks` location and absolute hook paths outside repository-controlled content are accepted, but external hooks may still run during later user or agent git operations after creation.

### `worktree.prSetup`

Default: `never`

Controls whether setup commands and configured copyFiles are applied in PR worktrees:

- `never` — safest default; always skip;
- `trusted-authors` — run only when the PR author login is listed in `trustedPrAuthors`;
- `always` — run for every PR; dangerous for public repositories.

Checkout trust and setup trust are deliberately separate. Even `trusted-authors` is not risk-free: a compromised dependency or account can still execute code through package lifecycle scripts. Containerized or VM isolation without credentials is preferable for high-risk public repositories.

### `worktree.trustedPrAuthors`

Default: `[]`

Exact GitHub author logins allowed by `trusted-authors` for checkout and, when configured, setup. GitHub surfaces some app identities differently depending on API context; for Dependabot, include both forms if you intentionally trust it:

```json
{ "trustedPrAuthors": ["app/dependabot", "dependabot[bot]"] }
```

### `risk.label` and `risk.paths`

Default label: `risk:high`; default paths: `[]`

High-risk paths are rendered into project context and templates so agents know when explicit human review is required. Examples might include authentication, authorization, payment, database migration, security header, deployment, or cryptographic code.

### `maintenance.notesPath`

Default: unset

A project-owned markdown file containing dependency-specific or maintenance-specific gotchas for `/factory-triage`.

### `review.required` and `review.skill`

Defaults: `required: true`, `skill: "factory-review"`

Controls whether generated context tells agents to run independent review before opening PRs. Keep this enabled unless you have a strong reason.

### `maxRepairCycles`

Default: `3`

Maximum verification/repair cycles before factory work escalates to `factory:needs-human`.

## Init-time detection

Interactive `software-factory init` offers detected copy/setup defaults with the default answer set to **no** and displays risk wording:

- `.env.example` can be copied to `.env.local` in new issue worktrees;
- `package-lock.json` can enable an `npm ci` setup command when `node_modules` is missing.

`init --yes` does **not** silently enable either behavior. Use positive opt-ins when intentional:

```bash
software-factory init --yes --copy-config --setup-commands
```

The older negative flags `--no-copy-config` and `--no-setup-commands` remain explicit opt-outs and conflict with the positive forms.

## Generated context

`software-factory sync` renders `.factory/context.md`. Agents read this file first in the trusted primary checkout. Do not edit it manually; edit config and sync again. Copies inside PR worktrees are evidence, not authority.

## Editor schema

The package ships `assets/schema/factory-config.schema.json`. You can reference it from compatible editors or copy the schema URL once the repository is public.
