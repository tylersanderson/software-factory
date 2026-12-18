# CLI reference

`software-factory` is a Node CLI. It writes human output to stdout, fatal diagnostics to stderr, and uses a nonzero exit status for failure. `--json` is available where shown below. JSON payloads include `schemaVersion: 1` and a stable `type` discriminator.

Global options:

- `--cwd <path>` — operate on another checkout; commands normalize to the git repository root when possible.
- `--help` — print command surface.
- `--version` — print package version.

## Installation and maintenance

### `software-factory init [options]`

Creates `.factory/config.json` and installs managed files. Important options:

- `--yes` — accept safe defaults noninteractively. It does **not** silently enable optional git hooks, templates, copy rules, or setup commands.
- `--verify-command <command>` — configure the verification gate. Examples: `npm run verify`, `make verify`, `./scripts/verify`.
- `--agents <targets>` — comma-separated `devin,claude,codex,cursor,windsurf,gemini,manual`, or `none` for core CLI only.
- `--agent-hooks` / `--no-agent-hooks`, `--agent-skills` / `--no-agent-skills`, `--agent-instructions` / `--no-agent-instructions` — control integration layers.
- `--skip-package-scripts` — do not add `factory:worktree*` package aliases.
- `--install-git-hooks` / `--no-install-git-hooks` — opt in or out of `.githooks/pre-push` and `core.hooksPath`. The hook is POSIX `sh`; on Windows it relies on the shell bundled with Git for Windows.
- `--templates` / `--no-templates` — install or omit generic GitHub issue/PR templates.
- `--copy-config` / `--no-copy-config` — opt in or out of the detected `.env.example` copy rule.
- `--setup-commands` / `--no-setup-commands` — opt in or out of detected dependency-install setup.
- `--remote <name>` and `--no-fetch` — configure provider remote and fetch behavior.
- `--dry-run` — preview without writing.
- `--force` — overwrite an existing config after backup/review.

Interactive input that ends early fails with instructions to pass `--yes` plus explicit flags.

### `software-factory doctor [--json]`

Checks runtime prerequisites, config validity, verification configuration, managed-file drift, hook files/runtime probes, copy/setup safety, PR trust, git hook trust, labels, operation locks, journals, project documentation, editor schema alignment, and Windows UNC/long-path advisories where applicable.

Required failures make the exit status `1`. Warnings do not fail doctor, but they can mean part of the GitHub or PR workflow is unavailable. JSON type: `software-factory.doctor-report`.

### `software-factory sync [--check] [--dry-run] [--force] [--package-scripts]`

Reconciles managed files with `.factory/config.json` and the installed package version.

- `--check` reports drift without repair and exits nonzero if changes are needed.
- `--dry-run` prints planned actions without writing.
- `--force` deliberately replaces modified managed content after backup.
- `--package-scripts` conservatively merges factory aliases into `package.json`.

### `software-factory uninstall [--dry-run] [--force] [--include-config]`

Removes generated integration while preserving project-owned content. `.factory/config.json` is preserved unless `--include-config` is passed; removed config content is backed up first. Merged host hook files may remain as structurally empty files because their pre-installation ownership cannot always be proven. Removing the npm dependency/global package is separate.

### `software-factory recover [--force]`

Inspects an interrupted mutation journal. Without `--force`, prints recovery guidance and exits nonzero when recovery is required. With `--force`, performs conservative repair using forced sync/uninstall semantics and backs up modified content first.

## Worktree commands

### Issue worktrees

- `worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]`
- `worktree clean <issue-number> [--force] [--if-exists] [--delete-branch]`
- `worktree status <issue-number> [--json]`
- `worktree repair <issue-number> [--json]`

`create` uses GitHub issue metadata when available. Without metadata, an explicit or fallback slug/prefix can still create a local worktree with a warning. Existing canonical branches fail closed unless `--reuse-branch` is deliberate. Cleanup does not delete branches unless `--delete-branch` is passed.

### PR worktrees

- `worktree create-pr <pr-number> [--json] [--no-fetch] [--allow-untrusted] [--allow-control-plane-changes]`
- `worktree clean-pr <pr-number> [--force] [--if-exists]`
- `worktree status-pr <pr-number> [--json]`
- `worktree repair-pr <pr-number> [--json]`

PR checkout is governed by trust policy. `--allow-untrusted` and `--allow-control-plane-changes` are explicit per-command operator exceptions, not sandboxing.

### Maintenance commands

- `worktree prune [--json]` — inspect/remove orphaned factory worktree registrations.
- `labels create [--dry-run]` — create missing factory/type labels through `gh`.
- `port issue <number>` and `port pr <number>` — print deterministic suggested ports.

## Internal hook entrypoints

`guard-exec` and `session-start` are invoked by generated host hook files. They are public process entrypoints for packaging reasons but are not intended as normal operator commands.

## Structured errors

Fatal errors may be prefixed with bracketed codes: `CONFIG_INVALID`, `MANIFEST_CORRUPT`, `JOURNAL_CORRUPT`, `SYNC_CONFLICT`, `WORKTREE_STALE_METADATA`, `WORKTREE_BRANCH_EXISTS`, `PR_TRUST_REFUSED`, `CONTROL_PLANE_REFUSED`, `EXTERNAL_TOOL_MISSING`, `GIT_VERSION_UNSUPPORTED`, `OPERATION_IN_PROGRESS`, or `RECOVERY_REQUIRED`. Automation should treat any nonzero exit as failure even if no code is present.
