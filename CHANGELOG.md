# Changelog

## 0.1.0 — Unreleased

Initial public release preparation.

### Security

- strict issue lifecycle enforcement mechanically requires exactly one valid lifecycle label, implementation-eligible state, and a recorded `factory:ready` labeling event; optional `security.readyApprovers` can enforce complete ready-label actor login identities using GitHub's case-insensitive account identity semantics, while the empty default intentionally keeps actor provenance optional; `issue inspect` surfaces an advisory non-blocking notice when the issue was edited or commented after the latest ready-labeling event;
- lifecycle labels are changed through deterministic factory CLI transitions and interactive human `issue mark-ready` approval rather than direct agent-driven `gh` label mutation;
- PR trust/control-plane exceptions default to local interactive approval artifacts bound to repository, PR number, exact head/base commits, and selected exception kinds; artifact writes are schema/digest validated before creation, and direct legacy flags are retained only behind explicit `security.prExceptionMode: "legacy-flags"` compatibility configuration;
- PR metadata uses paginated GitHub REST file data, validated head/base commit SHA shape, rename-aware control-plane detection, and fail-closed incomplete-file handling; control-plane classification now includes dependency manifests/lockfiles, build/container entrypoints and wrappers, dependency automation configuration, MCP settings, and nested agent instruction files because they can redirect execution;
- dynamic dependency/build/test/verification execution in PR worktrees defaults to fail-closed isolated execution through explicitly configured Docker, Podman, or a custom runner; `isolation.provider: "none"` disables dynamic execution rather than falling back to the host, missing provider executables report `ISOLATION_UNAVAILABLE`, and `security.prExecutionMode: "host"` is an explicit unsafe compatibility setting;
- Docker/Podman execution uses an explicit trusted image, no network by default, pull-if-missing behavior, a read-only root filesystem, dropped capabilities, no-new-privileges, memory/PID limits, filtered environment, and bounded temporary filesystems; non-root POSIX executions map the invoking host user/group into the container (with podman's `keep-id` user namespace so rootless subuid remapping cannot defeat it) so bind-mounted worktree files stay host-owned rather than root-owned, with `HOME` redirected to a writable tmpfs unless explicitly passed and tmpfs mounts requesting mode 1777 explicitly because patched runc versions no longer default them to world-writable, and digest-pinned image references are documented as the recommended configuration; custom runners use absolute or PATH-resolved executables launched from a neutral filesystem-root working directory rather than the PR worktree, while their isolation strength remains operator-defined;
- PR verification/command JSON evidence includes the exact worktree HEAD before and after dynamic execution plus stable-head validation, so output cannot silently represent a revision different from the approved PR head;
- `risk.label` is kept disjoint from lifecycle labels so the approved risk-label mutation path cannot become a lifecycle-control bypass;
- the command guard additionally recognizes common nested shell payloads, dangerous GraphQL mutation names, GitHub API mutation endpoints including `git/refs` branch mutations, repository lifecycle operations (`gh repo delete`/`archive`), lifecycle-label mutation, catastrophic recursive removal shapes including trailing-slash and dot-suffix home/root variants (`~/`, `~/.`, `$HOME/.`), base-branch deletion, rename-over, copy-over, and force-update forms, `core.hooksPath` redirection through persistent `git config` writes, `git -c`/`--config-env` per-command injection, or `GIT_CONFIG_*` environment injection, forced `git clean` and `git reset --hard` work destruction (re-enabled only by the explicit `FACTORY_ALLOW_DESTRUCTIVE_LOCAL=1` session override), conservative credential-file access shapes, and recognized dynamic execution inside factory PR worktrees, while remaining documented as accident prevention rather than a sandbox;
- project configuration uses structured `executable`/`args` setup commands or explicit `shellCommand`, bounded timeouts, filtered child-process environments, explicit `passEnv`, and sanitized truncated failure output;
- PR worktree checkout defaults to complete trusted author login forms matched case-insensitively, fails closed for missing trust metadata, incomplete changed-file lists, control-plane modifications, stale head reuse, setup-induced head mutation, and checkout-controlled git hooks; hook validation covers linked-worktree conditional configuration and all repository worktrees, while checkout itself forces a temporary empty hooks path and uses a detached HEAD to avoid hook execution and local PR branch leaks;
- legacy `--allow-untrusted` and `--allow-control-plane-changes` direct exceptions are no longer the default approval model and are never valid agent authority;
- PR worktree files are documented and rendered as untrusted evidence rather than agent authority, with instructions not to open PR worktrees as new agent project roots; hook runtime configuration is loaded from the trusted primary checkout when executing inside linked worktrees;
- init no longer silently enables detected env copying or dependency setup in `--yes` mode; positive opt-in flags are required, and interactive container isolation requires an explicit trusted image answer rather than installing a mutable default image;
- doctor reports unsafe copy templates, sensitive `passEnv`, shell setup usage, permissive PR trust, checkout-controlled hooks, invalid managed-install provenance, and approval-artifact hygiene problems (invalid or unexpected files, permissions broader than owner-only) alongside operator guidance to run `pr approve` personally outside agent sessions;
- Windows drive-relative paths, symlinked copy/managed paths, ambiguous worktree reuse, and unsafe atomic-write temp handling are rejected or hardened;
- the guard covers simple `env` wrappers, PR merge API endpoints, and obvious direct base-ref rewrites while remaining documented as accident prevention rather than a sandbox;
- factory git child processes never inherit ambient `GIT_*` environment variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_CONFIG_PARAMETERS`, count-based `GIT_CONFIG_*` injection, `GIT_SSH_COMMAND`, and similar), so repository discovery and git configuration cannot be redirected through an agent-controlled shell environment; the internal PR-checkout hook-isolation override re-adds only its own deliberate entries on a sanitized base;
- PR-controlled preparation that mutates the worktree `.git` metadata file fails closed, and isolated container execution bind-mounts a verified copy of that metadata file over `/workspace/.git` so in-container git operations cannot escape into host repository metadata through the gitfile path;
- CI/publish workflows use least-privilege permissions, pinned actions, release environment protection, canonical tag/version/lockfile/changelog validation, parser-checked release-notes consistency, an integrity-verified npm CLI, exact-artifact smoke testing, split build/staging privileges, npm staged publishing, SBOM generation, artifact attestation, and manual-dispatch rehearsal without npm authority;
- package smoke tests reject development artifacts and embedded source content in source maps.

### Added

- `software-factory` CLI with init, doctor, sync, worktree, issue lifecycle, PR inspection/approval/verification/execution, labels, and port commands;
- isolated issue and PR git worktree lifecycle, including canonical issue-worktree verification and isolated PR verification/command execution;
- Devin `PreToolUse` exec guard and `SessionStart` context hook, plus beta host-hook adapters for Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI;
- exact-shape migration for known legacy generated Devin, Gemini, and Windsurf hook entries, with unrecognized factory-shaped entries failing closed for review;
- managed sync, target disablement, drift detection, and uninstall support for runtime files, factory skills, host hooks, and the AGENTS block;
- managed-install provenance validation and doctor visibility using `.factory/manifest.json`;
- generalized `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review` skills;
- a strict `schemaVersion: 4` `.factory/config.json` shape with hard failure for missing, historical, or future versions and for unknown or obsolete fields, agent targets, provider remote/fetch controls, worktree layout, port ranges, and generated host-specific `.factory/context.md`;
- a narrow pre-1.0 programmatic root API limited to documented CLI-support operations and types;
- canonical compatibility, deprecation, migration, publishing, contributor, support, maintainer, conduct, and security documentation;
- richer root and packaged issue/PR intake templates that dogfood the factory lifecycle;
- a `maintenance` type label for bounded maintenance and dependency work;
- parser-based changelog validation, local `release:preflight` validation, positive versioned-documentation checks, and publish-workflow rehearsal support;
- `CHANGELOG.md` in the published npm artifact for downstream release reviewability.

### Changed

- internal architecture remediation from a full adversarial audit: the worktree engine is split into single-concern core modules behind a stable facade, per-host hook behavior is consolidated into codec-driven adapters with contract-tested control-plane coverage, all GitHub CLI/API access flows through a narrow audited seam, core/cli/sync failures use a closed structured error-code taxonomy, sync test-only hooks are excluded from the production runtime copy manifest, and mutation-lock/journal liveness detects PID reuse through process-start tokens;
- git 2.36 or newer is required for NUL-delimited worktree metadata parsing;
- init offers detected copy/setup defaults interactively, supports explicit opt-outs, reports readiness gaps, and avoids treating dry runs as completed installs;
- worktree/doctor JSON output includes a versioned machine-contract discriminator; worktree results expose structured next actions and cleanup commands, while removal results omit inapplicable port/setup fields;
- package.json factory aliases use conservative conflict-preserving merges rather than rewriting custom legacy scripts;
- the exec guard keeps Devin-specific cwd resolution in the hook adapter and detects `--no-verify` after commit pathspecs;
- malformed or unavailable guard input fails closed with host-specific deny/block output rather than silently removing mechanical protection;
- npm, pnpm, yarn, and bun are detected for setup/package-manager rendering; monorepo package scoping remains documented residual scope;
- non-Devin host adapters are explicitly beta and fixture-tested, with live host validation still required;
- coverage measurement now enforces ratcheted vitest thresholds (lines 86, statements 85, functions 86, branches 76) instead of reporting informationally only, and measures each unit of logic exactly once: the coverage test build compiles with sourcemaps through `tsconfig.coverage.json` so integration-test subprocess coverage of the built CLI and hook runtimes remaps onto `src`, while release builds continue to omit sourcemaps under the minimal-artifact policy;
- the publish workflow pins an exact Node patch version instead of floating latest resolution so release builds are reproducible;
- command-output redaction additionally covers Slack `xoxb-` tokens, `sk-` API keys, JWT shapes, and PEM private-key blocks;
- `baseBranch` validation rejects git-ref-illegal forms the previous pattern admitted, such as empty path components, trailing slashes, and `.lock` suffixes;
- cleaning a detached-HEAD factory worktree now correctly falls back to the registered branch metadata instead of silently treating the empty branch name as authoritative, and the compromised-PR verification diagnostic names the correct `worktree clean-pr` command;
- Cursor, Windsurf, and Gemini hook cwd dependence is documented per-host in adapter notes and troubleshooting guidance.
