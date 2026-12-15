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

### Changed

- init now offers detected copy/setup defaults interactively, supports explicit opt-outs, reports readiness gaps, and avoids treating dry runs as completed installs;
- worktree JSON output includes next-skill and cleanup commands, while removal results omit inapplicable port/setup fields;
- package.json factory aliases use conservative conflict-preserving merges rather than rewriting custom legacy scripts;
- the exec guard keeps Devin-specific cwd resolution in the hook adapter and detects `--no-verify` after commit pathspecs.
