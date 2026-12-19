# Changelog

## 0.1.0 — Unreleased

Initial public release.

Software Factory is a human-in-the-loop issue-to-PR harness for coding agents: structured specifications, isolated git worktrees, deterministic verification gates, independent review, and mechanical guardrails. This release establishes the public CLI, configuration format, generated-file contract, and skill workflow surface.

### Security

- the exec guard recognizes common nested shell payloads, dangerous GraphQL mutation names, GitHub API mutation endpoints including `git/refs` branch mutations, repository lifecycle operations, lifecycle-label mutation, catastrophic recursive removal shapes, base-branch deletion/rename/force-update forms, `core.hooksPath` redirection, forced `git clean`/`git reset --hard` work destruction, conservative credential-file access shapes, and recognized dynamic execution inside factory PR worktrees — documented as accident prevention, not a sandbox;
- factory git child processes never inherit ambient `GIT_*` environment variables, so repository discovery and git configuration cannot be redirected through an agent-controlled shell environment;
- PR checkout-controlled git hooks fail closed; factory-controlled checkout forces a temporary empty hooks path and uses a detached HEAD;
- approval artifacts are local integrity-checked operator records; agents are instructed never to create, modify, or delete them, and doctor reports approval-artifact hygiene problems;
- init never silently enables detected env copying or dependency setup; positive opt-in flags are required;
- setup commands use structured `executable`/`args` form with bounded timeouts, filtered child-process environments, explicit `passEnv`, and sanitized truncated failure output;
- CI/publish workflows use least-privilege permissions, pinned actions, release environment protection, canonical tag/version/lockfile/changelog validation, exact-artifact smoke testing, split build/staging privileges, npm staged publishing, SBOM generation, and artifact attestation.

### Added

- `software-factory` CLI: `init`, `doctor`, `sync`, `uninstall`, `recover`, `worktree` (create/clean/status/repair/list/verify/prune, with `--pr` for PR worktrees), `issue` (inspect/list/mark-ready/transition), `pr` (inspect/approve/verify/exec/apply-risk-label/approvals), `labels` (create/check/sync), and `port` commands, with machine-readable `--json` output, structured error codes, and command-scoped `--help`;
- strict `schemaVersion: 1` `.factory/config.json` with hard failure for unknown or obsolete fields, plus a locally synced `.factory/config.schema.json` for offline editor validation that always matches the installed version;
- isolated issue and PR git worktree lifecycle, including canonical issue-worktree verification and isolated PR verification/command execution;
- strict issue lifecycle enforcement: exactly one lifecycle label (`factory:draft` → `factory:ready` → `factory:in-progress` → `factory:in-review` → human merge, plus `factory:needs-human`), a recorded `factory:ready` labeling event before implementation, and interactive human `issue mark-ready` approval; optional `security.readyApprovers` enforces complete ready-label actor login identities;
- PR trust model: checkout limited to complete trusted author login forms matched case-insensitively, rename-aware control-plane detection over paginated changed-file metadata, fail-closed handling of incomplete metadata, and local interactive approval artifacts bound to exact head/base commits as the only exception mechanism;
- dynamic dependency/build/test/verification execution in PR worktrees is fail-closed by default and runs through explicitly configured Docker, Podman, or custom isolation with filtered environments, resource limits, and stable-head verification evidence;
- Devin `PreToolUse` exec guard and `SessionStart` context hook, plus beta host-hook adapters for Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI, driven by codec-based wire formats with contract-tested coverage;
- managed sync, drift detection, target disablement, and uninstall support for runtime files, factory skills, host hooks, and the AGENTS.md block, with provenance tracked in `.factory/manifest.json` and backups before forced replacement of user-modified content;
- `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review` skills rendered per host, with a canonical CLI invocation prefix in generated `.factory/context.md`;
- observability commands: `worktree list`, `issue list`, `pr approvals list`/`revoke`, and `labels check`/`sync`;
- interactive `init` with agent-host auto-detection, package-manager-aware verification/setup detection, minimal generated config, and an `--advanced` tier for isolation and git-hook prompts;
- grouped `doctor` output covering environment, configuration, managed files and hooks, security posture, and GitHub readiness;
- a narrow pre-1.0 programmatic root API limited to documented CLI-support operations and types;
- canonical compatibility, deprecation, migration, publishing, contributor, support, maintainer, conduct, and security documentation;
- root and packaged issue/PR intake templates that dogfood the factory lifecycle, plus a `maintenance` type label for bounded maintenance and dependency work.

Requirements: Node.js 22.14 or newer; git 2.36 or newer; GitHub CLI (`gh`) for GitHub-backed workflows.

Pre-1.0 minor releases may intentionally break CLI, config, generated-file, hook, skill, machine-JSON, or programmatic API compatibility. Exact-version pinning is the supported consumer posture; see [docs/compatibility.md](docs/compatibility.md).
