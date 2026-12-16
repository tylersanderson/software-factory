# Changelog

## 0.1.0 — Unreleased

Initial public release preparation.

### Added

- `software-factory` CLI with init, doctor, sync, worktree, labels, and port commands;
- isolated issue and PR git worktree lifecycle;
- Devin `PreToolUse` exec guard and `SessionStart` context hook;
- managed sync of runtime files, factory skills, hooks, and AGENTS block;
- generalized `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review` skills;
- versioned `.factory/config.json` project adapter and generated `.factory/context.md`;
- security documentation and trusted-publishing release workflow.

### Security

- configuration uses schema v2 with structured `executable`/`args` setup commands or explicit `shellCommand`, bounded timeouts, filtered child-process environments, explicit `passEnv`, and sanitized truncated failure output;
- PR worktree checkout defaults to exact trusted authors, fails closed for missing trust metadata, incomplete changed-file lists, control-plane modifications, stale head reuse, and checkout-controlled git hooks; hook validation covers linked-worktree conditional configuration and all repository worktrees, while checkout itself forces a temporary empty hooks path and uses a detached HEAD to avoid hook execution and local PR branch leaks;
- `--allow-untrusted` and `--allow-control-plane-changes` are explicit per-command operator exceptions rather than defaults;
- PR worktree files are documented and rendered as untrusted evidence rather than agent authority, with instructions not to open PR worktrees as new agent project roots; hook runtime configuration is loaded from the trusted primary checkout when executing inside linked worktrees;
- init no longer silently enables detected env copying or dependency setup in `--yes` mode; positive opt-in flags are required;
- doctor reports unsafe copy templates, sensitive `passEnv`, shell setup usage, permissive PR trust, and checkout-controlled hooks;
- Windows drive-relative paths, symlinked copy/managed paths, ambiguous worktree reuse, and unsafe atomic-write temp handling are rejected or hardened;
- the guard covers simple `env` wrappers, PR merge API endpoints, and obvious direct base-ref rewrites while remaining documented as accident prevention rather than a sandbox;
- CI/publish workflows use least-privilege permissions, pinned actions, release environment protection, tag/version validation, and an integrity-verified npm CLI;
- package smoke tests now reject development artifacts and embedded source content in source maps.

### Changed

- git 2.36 or newer is required for NUL-delimited worktree metadata parsing;
- init now offers detected copy/setup defaults interactively, supports explicit opt-outs, reports readiness gaps, and avoids treating dry runs as completed installs;
- worktree JSON output includes next-skill and cleanup commands, while removal results omit inapplicable port/setup fields;
- package.json factory aliases use conservative conflict-preserving merges rather than rewriting custom legacy scripts;
- the exec guard keeps Devin-specific cwd resolution in the hook adapter and detects `--no-verify` after commit pathspecs.
