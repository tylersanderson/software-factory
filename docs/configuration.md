# Configuration reference

Software Factory uses `.factory/config.json` as the thin project adapter. The file is project-owned and committed. Run `software-factory sync` after changing it so `.factory/context.md` and managed assets reflect the change.

## Minimal example

```json
{
  "baseBranch": "main",
  "verifyCommand": "npm run verify"
}
```

Missing optional fields use safe defaults. `verifyCommand` is required by `doctor` for a project to be considered ready; there is no useful universal default. Configure the real project gate during init or edit the config before expecting a green readiness result. See [troubleshooting.md](troubleshooting.md) if doctor reports an empty command.

## Fields

### Config versioning

`.factory/config.json` is not schema-versioned. The package supports one current config shape. Unknown or obsolete fields, including `schemaVersion`, are rejected rather than silently migrated. The optional `$schema` URL is editor/version provenance and should match the installed package release; it is not a config-format version field.

### `agents.targets`, `agents.hooks`, `agents.skills`, and `agents.instructions`

Defaults: `targets: ["devin"]`, all integration booleans `true`

Selects which host integrations `sync` installs:

```json
{
  "agents": {
    "targets": ["devin", "claude", "manual"],
    "hooks": true,
    "skills": true,
    "instructions": true
  }
}
```

Supported targets are `devin`, `claude`, `codex`, `cursor`, `windsurf`, `gemini`, and `manual`. Non-Devin host adapters are beta. Use an empty target array for a core-CLI-only installation:

```json
{ "agents": { "targets": [] } }
```

- `hooks` controls host-specific mechanical shell guard hooks;
- `skills` controls factory skill and host command/workflow installation;
- `instructions` controls the managed factory block in `AGENTS.md`;
- `.factory/context.md` remains generated because it is the project operating contract.

### `provider.type`, `provider.remote`, and `provider.fetch`

Defaults: `type: "github"`, `remote: "origin"`, `fetch: true`

GitHub is the only implemented issue/PR provider in this release. `remote` selects the git remote used when refreshing the base branch; when that remote URL is a parseable GitHub URL, issue/label/PR `gh` calls also use it as an explicit `--repo` selector instead of relying on GitHub CLI remote-resolution heuristics. `fetch: false` disables that network operation; the CLI also supports per-command `--no-fetch` for issue and PR worktree creation.

### `layout.worktreeParent`, `layout.issueName`, and `layout.prName`

Defaults:

```json
{
  "layout": {
    "worktreeParent": "..",
    "issueName": "{repo}-wt-{number}",
    "prName": "{repo}-wt-pr-{number}"
  }
}
```

`worktreeParent` is a relative POSIX-style path resolved from the primary checkout and must point outside that checkout (normally `..` or a child of `..`). Its non-`..` segments must use portable filenames. Name templates must contain `{number}`, may contain `{repo}`, and must render one safe portable directory name rather than a nested path. The final rendered repository-specific name is validated again at creation time so unusual POSIX checkout names cannot silently create non-portable or ambiguous Windows paths.

Portable filename validation is intentionally strict in this pre-1.0 release. Concrete filesystem paths controlled by config must not contain Windows-invalid `<>:"|?*` characters, ASCII control characters, trailing spaces/dots, or reserved Windows device basenames such as `CON`, `NUL`, `COM1`, or `LPT1` (including extension forms such as `CON.txt`). This applies to project docs, copy paths, setup predicates, maintenance notes paths, worktree parents, and worktree names. It does not apply to `risk.paths`, which are advisory patterns rather than concrete filesystem destinations.

### `ports.primary`, `ports.issueBase`, `ports.prBase`, and `ports.modulo`

Defaults: `3100`, `3101`, `3201`, and `90`

Controls deterministic local port suggestions. Issue and PR ranges are `base + (number % modulo)` and must not overlap or exceed the TCP port range.

### `baseBranch`

Default: `main`

The protected integration branch. The guard blocks direct commits and pushes to this branch. Worktrees are created from `<provider.remote>/<baseBranch>` when available, falling back to the local branch with a visible warning when refresh or metadata lookup is unavailable.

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

- paths must be relative, stay inside their respective checkout, use portable filenames, and must not use drive-prefixed or parent-traversal forms;
- destinations must be unique after normalizing slash direction, `.` path segments, Unicode NFC, and letter case; exact, case-only, separator-only, and normalization-only duplicates are validation errors because their behavior would depend on the host filesystem;
- symlinked destination path components are rejected; committed symlink or other non-regular-file sources are skipped with a warning;
- `ifMissing: true` preserves an existing destination;
- use only tracked, non-secret templates. The destination should be gitignored and must not be tracked;
- bytes are read from the committed `HEAD` version of the source, not from the mutable working-tree file. Dirty or untracked sources are skipped with a warning rather than propagated into a supposedly clean worktree;
- copied files and completion state are recorded in factory worktree preparation metadata;
- do not copy real `.env` files, credentials, or key material. Prefer non-secret local development values.

`doctor` warns when a source does not look like a reviewable template, appears to contain non-placeholder secret assignments, or when the destination is tracked/not ignored.

### `worktree.setupCommands`

Default: `[]`

Commands run inside newly created issue worktrees when their conditions match. Each command requires exactly one of two explicit forms.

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
- `shellCommand` is intentionally explicit and cannot be combined with `args`. It is interpreted by `/bin/sh` on macOS/Linux and by cmd.exe on Windows, so a single shell command is not portable unless written for both dialects. Prefer structured `executable`/`args` for cross-platform projects;
- `timeoutSeconds` is required to be an integer from 1 to 3600 and defaults to 600;
- `passEnv` contains exact environment variable names copied from the parent process. Matching is case-sensitive even on Windows because the filtered environment preserves both POSIX and Windows conventions; use canonical uppercase names such as `PATH`, `SYSTEMROOT`, or `NPM_CONFIG_CACHE` in shared cross-platform configs. Avoid token/secret-like names unless absolutely necessary;
- setup commands receive a filtered environment rather than the full parent environment. Token-like variables, proxy variables, cloud credentials, and SSH agent state are omitted unless explicitly named in `passEnv`;
- matching `ifFileExists`/`ifMissing` paths must be relative and stay inside the worktree;
- setup failure output is truncated and best-effort redacted, but redaction is not a substitute for environment filtering;
- timeouts terminate the spawned process tree where the platform supports process groups or task-tree termination. Setup completion is recorded in factory worktree metadata; `software-factory worktree repair` can explicitly resume interrupted preparation.

These commands are project-trusted configuration and may execute arbitrary code. On Windows, executable lookup follows effective `PATHEXT` ordering; `.cmd`/`.bat` shims are invoked through cmd.exe because Windows requires it, while `.ps1` and other interpreter scripts are not launched implicitly. Invoke an intended interpreter explicitly or use a deliberate `shellCommand` instead. Prefer direct executables where practical.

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

A project-owned markdown file containing dependency-specific or maintenance-specific gotchas for the factory-triage workflow.

### `review.required` and `review.skill`

Defaults: `required: true`, `skill: "factory-review"`

Controls whether generated context tells agents to run independent review before opening PRs. Keep this enabled unless you have a strong reason.

### `maxRepairCycles`

Default: `3`

Maximum verification/repair cycles before factory work escalates to `factory:needs-human`.

## Monorepos and nonstandard project layouts

The factory operates at the git repository root; there is not yet a first-class package/workspace scope. Monorepos can still use it by making root-level commands explicit, for example `npm --prefix packages/app run verify` or `npm --prefix packages/app ci` in setup commands. Arrange commands so they do not assume every workspace uses the same package manager or verification gate.

`layout` and `ports` can reduce path/port collisions between multiple factory-enabled repositories, but issue and PR numbers are still repository-global and `.factory/config.json` is still singular. Treat deeper monorepo package scoping as pre-1.0 residual scope rather than claiming full support.

## Init-time detection

Interactive `software-factory init` offers detected copy/setup defaults with the default answer set to **no** and displays risk wording:

- `.env.example` can be copied to `.env.local` in new issue worktrees;
- npm, pnpm, yarn, or bun lockfiles can enable the matching dependency install setup command when `node_modules` is missing.

`init --yes` does **not** silently enable either behavior. Use positive opt-ins when intentional:

```bash
software-factory init --yes --copy-config --setup-commands
```

The older negative flags `--no-copy-config` and `--no-setup-commands` remain explicit opt-outs and conflict with the positive forms.

## Generated context

`software-factory sync` renders `.factory/context.md`. Agents read this file first in the trusted primary checkout. Do not edit it manually; edit config and sync again. Copies inside PR worktrees are evidence, not authority.

## Editor schema

The package ships `assets/schema/factory-config.schema.json`. Init writes a versioned raw GitHub tag URL into `$schema` (for example `.../v0.1.0/...` for version 0.1.0) so compatible editors validate against the schema corresponding to the installed package rather than mutable `main`. The schema intentionally omits a separate mutable `$id`; the versioned retrieval URL is the editor-facing identity.
