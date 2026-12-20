# CLI reference

`sfactory` is a Node CLI. It writes human output to stdout, fatal diagnostics to stderr, and uses a nonzero exit status for failure. `--json` is available where shown below. JSON payloads include `schemaVersion: 1` and a stable `type` discriminator.

Global options:

- `--cwd <path>` — operate on another checkout; commands normalize to the git repository root when possible.
- `-h`, `--help` — print help. Top-level help lists commands; `sfactory <command> --help` or `sfactory help <command>` prints command-specific usage.
- `-v`, `--version` — print package version.

## Installation and maintenance

### `sfactory init [options]`

Creates `.factory/config.json` and installs managed files. Important options:

- `-y`, `--yes` — accept detected defaults noninteractively. It does **not** silently enable optional git hooks, templates, copy rules, or setup commands.
- `--verify-command <command>` — configure the verification gate. Examples: `npm run verify`, `make verify`, `./scripts/verify`.
- `--agents <targets>` — comma-separated `devin,claude,codex,cursor,windsurf,gemini,manual`, or `none` for core CLI only. Interactive init auto-detects installed agent host directories as its default.
- `--agent-hooks` / `--no-agent-hooks`, `--agent-skills` / `--no-agent-skills`, `--agent-instructions` / `--no-agent-instructions` — control integration layers.
- `--skip-package-scripts` — do not add the `"factory": "sfactory"` package script alias.
- `--install-git-hooks` / `--no-install-git-hooks` — opt in or out of `.githooks/pre-push` and `core.hooksPath`. The hook is POSIX `sh`; on Windows it relies on the shell bundled with Git for Windows. Enabling checkout-controlled hooks makes PR worktree creation unavailable.
- `--templates` / `--no-templates` — install or omit generic GitHub issue/PR templates.
- `--copy-config` / `--no-copy-config` — opt in or out of the detected `.env.example` copy rule.
- `--setup-commands` / `--no-setup-commands` — opt in or out of detected dependency-install setup.
- `--remote <name>` and `--no-fetch` — configure provider remote and fetch behavior.
- `--install-mode <linked|vendored>` — choose how managed files reach the repository. `linked` installs thin shims that resolve the hook runtime, skill prompts, schema, and context from the installed sfactory package (so `npm install` delivers upgrades); `vendored` copies them into the repository. When the flag is omitted, interactive/`--yes` init auto-selects `linked` for Node projects that already depend on sfactory and `vendored` otherwise.
- `--advanced` — additionally prompt for base branch, PR checkout policy, container isolation, git pre-push hook installation, and install mode.
- `--dry-run` — preview without writing.
- `--force` — overwrite an existing config after backup/review.

Interactive input that ends early fails with instructions to pass `--yes` plus explicit flags. The written config is minimal: only fields that differ from factory defaults are persisted.

### `sfactory doctor [--json]`

Checks runtime prerequisites, config validity, verification configuration, managed-file drift, hook files/runtime probes, copy/setup safety, lifecycle/approval/execution security posture, isolation provider availability, PR trust, git hook trust, labels, operation locks, journals, project documentation, editor schema alignment, and Windows UNC/long-path advisories where applicable. Human output is grouped by category: Environment, Configuration, Managed files & hooks, Security posture, and GitHub readiness.

Security posture checks distinguish enforced defaults from explicit risk acceptance. They can report missing ready-actor provenance, host-mode PR execution, missing isolation configuration, permissive PR checkout/setup policy, bridge container networking, and secret-like `passEnv` names. Best-effort GitHub branch-protection visibility is reported as unknown when inaccessible; it is never treated as proof of external enforcement.

Required failures make the exit status `1`. Warnings do not fail doctor, but they can mean part of the GitHub or PR workflow is unavailable. JSON type: `sfactory.doctor-report`.

### `sfactory sync [--check] [--dry-run] [--force] [--package-scripts]`

Reconciles managed files with `.factory/config.json` and the installed package version.

- `--check` reports drift without repair and exits nonzero if changes are needed.
- `--dry-run` prints planned actions without writing.
- `--force` deliberately replaces modified managed content after backup.
- `--package-scripts` conservatively merges the `"factory": "sfactory"` script alias into `package.json`.

A mutating sync (no `--check`/`--dry-run`) ends by probing every configured host hook end to end — the host hook file must reference the correct entrypoint for the configured `installMode` and the guard runtime must accept a benign command. Probe failures print actionable detail to stderr and exit nonzero so broken hook wiring surfaces at sync time rather than in the next agent session. In `linked` mode a probe failure usually means dependencies have not been installed yet; run `npm install` and re-check with `sfactory doctor`.

### `sfactory uninstall [--dry-run] [--force] [--include-config]`

Removes generated integration while preserving project-owned content. `.factory/config.json` is preserved unless `--include-config` is passed; removed config content is backed up first. Local approval artifacts under `.factory/approvals/` are local operator records and are not treated as generated skill/hook assets. Merged host hook files may remain as structurally empty files because their pre-installation ownership cannot always be proven. Removing the npm dependency/global package is separate.

### `sfactory recover [--force]`

Inspects an interrupted mutation journal. Without `--force`, prints recovery guidance and exits nonzero when recovery is required. With `--force`, performs conservative repair using forced sync/uninstall semantics and backs up modified content first.

## Issue lifecycle commands

### `sfactory issue inspect <issue-number> [--json]`

Fetches issue labels and lifecycle events, then reports:

- title and, when returned by the API, body evidence (untrusted specification text in JSON form);
- exactly-one lifecycle-label validity;
- current lifecycle state;
- whether implementation is allowed;
- an advisory notice when the issue was edited or commented after the latest `factory:ready` event (non-blocking because comments and metadata edits also move the timestamp);
- recorded `factory:ready` provenance and its actor;
- configured approver enforcement or optional-actor mode;
- structured diagnostics when lifecycle metadata is missing or inconsistent.

JSON type: `sfactory.issue-inspection`.

### `sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]`

Lists open issues carrying factory lifecycle labels, with their current lifecycle state. `--state` filters to one lifecycle label (through a server-side `--label` filter); without `--state`, the query is restricted server-side to issues carrying any lifecycle label so non-factory issues cannot crowd them out of the result window. `--limit` caps the number of fetched results (default ordering is GitHub's). JSON type: `sfactory.issue-list`.

### `sfactory issue mark-ready <issue-number>`

Interactive human-readiness approval. It requires an interactive terminal, requires current state `factory:draft` or `factory:needs-human` (re-approval after a blocked run), displays the issue title, and requires the operator to type `ready` before coherently replacing lifecycle labels with `factory:ready`. Agents must not use `gh` or API label mutation as a substitute.

### `sfactory issue transition <issue-number> --to <lifecycle-label> [--json]`

Applies deterministic non-readiness lifecycle transitions. `--to` may be `factory:draft`, `factory:in-progress`, `factory:in-review`, or `factory:needs-human`. `factory:ready` is refused because readiness belongs to the interactive human approval flow; `factory:draft` is permitted because sending work back to the specification state only narrows automation eligibility. The command adds the target before removing other lifecycle labels so a partial failure preferentially leaves visibly invalid multi-label state rather than silently unlabeled work. JSON type: `sfactory.issue-transition`.

## Worktree commands

Issue worktrees are targeted by default; pass `--pr` to target PR worktrees instead. Issue-only flags (`--reuse-branch`, `--delete-branch`) are rejected together with `--pr`.

### Issue worktrees

- `worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]`
- `worktree clean <issue-number> [--force] [--if-exists] [--delete-branch] [--json]`
- `worktree status <issue-number> [--json]`
- `worktree repair <issue-number> [--json]`
- `worktree verify <issue-number> [--json]`

`create` uses GitHub issue metadata when available. In the default strict lifecycle mode it mechanically validates implementation eligibility before creation; explicit slug/prefix values control naming only and are not a lifecycle bypass. In advisory mode it remains a git-layout primitive and can create a local worktree from explicit/fallback slug data when metadata is unavailable. Existing canonical branches fail closed unless `--reuse-branch` is deliberate. Cleanup does not delete branches unless `--delete-branch` is passed. JSON types: `sfactory.worktree-result` (`create`/`clean`), `sfactory.worktree-status` (`status`), and `sfactory.worktree-repair` (`repair`).

`worktree verify` runs the configured `verifyCommand` in the trusted issue worktree on the host. It is for issue worktrees, not PR-controlled code. JSON type: `sfactory.worktree-verification`; failed gates use `VERIFICATION_FAILED`.

### PR worktrees

- `worktree create --pr <pr-number> [--json] [--no-fetch]`
- `worktree clean --pr <pr-number> [--force] [--if-exists] [--json]`
- `worktree status --pr <pr-number> [--json]`
- `worktree repair --pr <pr-number> [--json]`

PR checkout uses paginated GitHub REST metadata. It is governed by complete author-login trust matched case-insensitively, rename-aware control-plane detection, complete changed-file metadata, approval artifacts, safe hook-path validation, and exact head/base commit matching. If a PR head or base changes after approval, approval no longer applies. Existing worktrees whose checked-out commit no longer matches the PR head fail closed rather than being silently reused.

Untrusted-author and control-plane exceptions require a local approval artifact created interactively with `sfactory pr approve`. There are no command-line bypass flags.

`worktree.prSetup` is separate. `never` is absolute; approval does not turn setup on. When setup is enabled, PR-controlled setup uses the configured isolation provider when `security.prExecutionMode` is `isolated`.

### `worktree list [--json]`

Lists all active factory issue and PR worktrees: kind, number, path, branch, dirty state, suggested port, and preparation/drift status. JSON type: `sfactory.worktree-list`.

### Maintenance

`worktree prune [--json]` inspects and removes orphaned factory worktree registrations. JSON type: `sfactory.worktree-prune`.

## PR inspection, approval, and execution

### `sfactory pr inspect <pr-number> [--json]`

Reports server-side PR metadata and deterministic classification without executing PR-controlled code:

- author and trust decision;
- head/base refs and exact commit IDs;
- changed file count, completeness, and rename-aware paths;
- control-plane paths;
- configured and deterministic high-risk/execution-sensitive classification;
- required approval exceptions and whether the local artifact is satisfied.

JSON type: `sfactory.pr-inspection`. Use this before `pr approve` or `worktree create --pr` when risk is uncertain.

### `sfactory pr approve <pr-number>`

Interactive operator command. It requires a terminal, displays the same inspection evidence, and asks the operator to select required exception kinds. It writes a local artifact under `.factory/approvals/` binding the repository, PR number, exact head/base commits, exception kinds, approval time, and best-effort local `gh` actor. Artifacts expire 7 days after their recorded approval time, are only trusted when owner-only permissions and a digest-matching filename are intact, and are never read through symlinked paths.

Artifacts are local integrity-checked records, not cryptographic portable proof. Anyone with local write access can alter them; agents must never create or edit them. A head/base change invalidates them.

### `sfactory pr approvals list [--json]`

Lists local approval artifacts under `.factory/approvals/` with their PR numbers, exception kinds, bound commits, and approval times. JSON type: `sfactory.pr-approval-list`.

### `sfactory pr approvals revoke <pr-number> [--json]`

Deletes the local approval artifact for a PR. The artifact is a local record, so revocation is a local operation; in-flight worktrees already created are not removed. JSON type: `sfactory.pr-approval-revoke`.

### `sfactory pr verify <pr-number> [--json]`

Creates or safely reuses the PR worktree and runs the configured `verifyCommand` for that PR. With the default `security.prExecutionMode: "isolated"`, execution requires configured Docker/Podman/custom isolation. `host` mode is explicit unsafe compatibility configuration; for `any-author` projects it additionally requires a valid `untrusted` approval artifact when the PR author is not trusted. JSON includes exact PR head/base commit SHAs tied to the evidence plus `worktreeHeadBefore`, `worktreeHeadAfter` when readable, boolean `stableHead`, and boolean `workingTreeClean`; nonzero/timeout results fail with `VERIFICATION_FAILED`, as does a command that changes the worktree HEAD, mutates tracked files, or creates new non-ignored files in the host worktree. Dirty existing PR worktrees are refused rather than reused. JSON type: `sfactory.pr-verification`.

### `sfactory pr exec <pr-number> --command <command> [--json]`

Creates or safely reuses the PR worktree and runs one operator-specified dynamic command through the same isolation policy. Use it for targeted diagnostics such as `npm test -- specific`. Do not use it to bypass review of the command being executed. JSON includes exact head/base commit SHAs and the same stable-head and working-tree-clean evidence as `pr verify`; a command that changes the worktree HEAD or mutates the host worktree fails verification. JSON type: `sfactory.pr-command-result`.

### `sfactory pr apply-risk-label <pr-number> [--json]`

Recomputes PR risk from server-side file metadata and deterministic path/configured classifiers, then applies the configured `risk.label` through the GitHub API only when the PR is high risk. It does not remove a manually applied label and does not use PR comments or release notes as authority. JSON type: `sfactory.pr-risk-label`.

## Label commands

- `labels create [--dry-run]` — create missing factory/type labels through `gh`. Never modifies existing labels.
- `labels check [--json]` — report missing labels and drifted colors/descriptions without making changes; exits nonzero when the label set is incomplete or drifted. JSON type: `sfactory.labels-check`.
- `labels sync [--dry-run] [--json]` — create missing labels and repair drifted colors/descriptions so the label set matches the factory definitions. JSON type: `sfactory.labels-sync`.

## Project contract and skill prompts

### `sfactory context [--json]`

Renders the project operating contract live from `.factory/config.json` in the trusted primary checkout: core rules, the canonical CLI invocation prefix, verification gate, GitHub repository selector, security posture, high-risk paths, agent workflow invocations, and verification guidance. In `linked` install mode this command is the canonical always-current replacement for the vendored `.factory/context.md` file, and SessionStart-capable hosts receive its key facts automatically. JSON type: `sfactory.context` with `installMode`, `cliPrefix`, `githubRepo`, and `markdown` fields.

### `sfactory skill <name>` and `sfactory skill list [--json]`

`sfactory skill <name>` prints the authoritative prompt for one factory skill (`factory-spec`, `factory-run`, `factory-triage`, `factory-review`) from the installed package. Thin `linked`-mode skill stubs invoke this command so prompt improvements ship with `npm install` and never require a sync. `sfactory skill list` prints the available skills with their frontmatter descriptions; `--json` emits a `sfactory.skill-list` envelope. An unknown skill name fails with `INVALID_INPUT`.

## Port hints

`port issue <number>` and `port pr <number>` print deterministic suggested ports.

## Internal hook entrypoints

`host-hook` is invoked by generated host hook files. In `vendored` mode the invocation is `node .factory/runtime/hooks/host-hook.js <host> <guard|session-start>`; in `linked` mode hosts invoke the static shim `node .factory/hook.mjs <host> <guard|session-start>`, which delegates to the `sfactory/hook` package export in the installed dependency and fails closed with a host-valid deny encoding when the package cannot be loaded. It is a public process entrypoint for packaging reasons but is not intended as a normal operator command.

## Structured errors

Fatal errors may be prefixed with bracketed codes: `CONFIG_INVALID`, `CONFIG_SCHEMA_VERSION_UNSUPPORTED`, `MANIFEST_CORRUPT`, `JOURNAL_CORRUPT`, `SYNC_CONFLICT`, `WORKTREE_STALE_METADATA`, `WORKTREE_BRANCH_EXISTS`, `PR_TRUST_REFUSED`, `CONTROL_PLANE_REFUSED`, `ISSUE_LIFECYCLE_REFUSED`, `PR_APPROVAL_REQUIRED`, `ISOLATION_UNAVAILABLE`, `VERIFICATION_FAILED`, `EXTERNAL_TOOL_MISSING`, `GIT_VERSION_UNSUPPORTED`, `OPERATION_IN_PROGRESS`, `RECOVERY_REQUIRED`, `CLI_USAGE`, `INVALID_INPUT`, `GITHUB_API_ERROR`, `GIT_OPERATION_FAILED`, `COMMAND_FAILED`, `WORKTREE_INVALID`, `SETUP_FAILED`, or `PR_APPROVAL_INVALID`. Automation should treat any nonzero exit as failure even if no code is present.
