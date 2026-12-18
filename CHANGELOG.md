# Changelog

## 0.1.0 — Unreleased

Initial public release preparation.

### Security

- project configuration uses structured `executable`/`args` setup commands or explicit `shellCommand`, bounded timeouts, filtered child-process environments, explicit `passEnv`, and sanitized truncated failure output;
- PR worktree checkout defaults to exact trusted authors, fails closed for missing trust metadata, incomplete changed-file lists, control-plane modifications, stale head reuse, and checkout-controlled git hooks; hook validation covers linked-worktree conditional configuration and all repository worktrees, while checkout itself forces a temporary empty hooks path and uses a detached HEAD to avoid hook execution and local PR branch leaks;
- `--allow-untrusted` and `--allow-control-plane-changes` are explicit per-command operator exceptions rather than defaults;
- PR worktree files are documented and rendered as untrusted evidence rather than agent authority, with instructions not to open PR worktrees as new agent project roots; hook runtime configuration is loaded from the trusted primary checkout when executing inside linked worktrees;
- init no longer silently enables detected env copying or dependency setup in `--yes` mode; positive opt-in flags are required;
- doctor reports unsafe copy templates, sensitive `passEnv`, shell setup usage, permissive PR trust, checkout-controlled hooks, and invalid managed-install provenance;
- Windows drive-relative paths, symlinked copy/managed paths, ambiguous worktree reuse, and unsafe atomic-write temp handling are rejected or hardened;
- the guard covers simple `env` wrappers, PR merge API endpoints, and obvious direct base-ref rewrites while remaining documented as accident prevention rather than a sandbox;
- CI/publish workflows use least-privilege permissions, pinned actions, release environment protection, canonical tag/version/lockfile/changelog validation, parser-checked release-notes consistency, an integrity-verified npm CLI, exact-artifact smoke testing, split build/staging privileges, npm staged publishing, SBOM generation, artifact attestation, and manual-dispatch rehearsal without npm authority;
- package smoke tests reject development artifacts and embedded source content in source maps.

### Added

- `software-factory` CLI with init, doctor, sync, worktree, labels, and port commands;
- isolated issue and PR git worktree lifecycle;
- Devin `PreToolUse` exec guard and `SessionStart` context hook, plus beta host-hook adapters for Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI;
- exact-shape migration for known legacy generated Devin, Gemini, and Windsurf hook entries, with unrecognized factory-shaped entries failing closed for review;
- managed sync, target disablement, drift detection, and uninstall support for runtime files, factory skills, host hooks, and the AGENTS block;
- managed-install provenance validation and doctor visibility using `.factory/manifest.json`;
- generalized `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review` skills;
- a single current unversioned `.factory/config.json` shape with hard failure for unknown or obsolete fields, agent targets, provider remote/fetch controls, worktree layout, port ranges, and generated host-specific `.factory/context.md`;
- a narrow pre-1.0 programmatic root API limited to documented CLI-support operations and types;
- canonical compatibility, deprecation, migration, publishing, contributor, support, maintainer, conduct, and security documentation;
- richer root and packaged issue/PR intake templates that dogfood the factory lifecycle;
- a `maintenance` type label for bounded maintenance and dependency work;
- parser-based changelog validation, local `release:preflight` validation, positive versioned-documentation checks, and publish-workflow rehearsal support;
- `CHANGELOG.md` in the published npm artifact for downstream release reviewability.

### Changed

- git 2.36 or newer is required for NUL-delimited worktree metadata parsing;
- init offers detected copy/setup defaults interactively, supports explicit opt-outs, reports readiness gaps, and avoids treating dry runs as completed installs;
- worktree/doctor JSON output includes a versioned machine-contract discriminator; worktree results expose structured next actions and cleanup commands, while removal results omit inapplicable port/setup fields;
- package.json factory aliases use conservative conflict-preserving merges rather than rewriting custom legacy scripts;
- the exec guard keeps Devin-specific cwd resolution in the hook adapter and detects `--no-verify` after commit pathspecs;
- malformed or unavailable guard input fails closed with host-specific deny/block output rather than silently removing mechanical protection;
- npm, pnpm, yarn, and bun are detected for setup/package-manager rendering; monorepo package scoping remains documented residual scope;
- non-Devin host adapters are explicitly beta and fixture-tested, with live host validation still required.
