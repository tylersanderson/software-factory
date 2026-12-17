# Software Factory repository — agent guidelines

## Verification

- Use npm, not another package manager.
- Install with `npm ci --ignore-scripts --no-audit --no-fund` when dependencies change or a clean baseline is needed.
- Run `npm run verify` before considering changes complete.
- The package intentionally has zero runtime dependencies.
- Do not add install lifecycle scripts.

## Architecture

- `src/core/` contains deterministic, agent-agnostic behavior.
- `src/cli/` contains command-specific orchestration and output.
- `src/agents/` contains host adapter metadata, workflow invocation rendering, and generated hook configuration.
- `src/hooks/` contains thin host hook entrypoints over deterministic core guard/session behavior.
- `src/sync/` contains managed-file installation, ownership, disable, and uninstall logic.
- `assets/skills/` contains prompt workflow assets. Keep these generic; project-specific framework knowledge belongs in consuming projects.
- `assets/templates/` and `assets/schema/` are packaged inputs to sync/init.

## Safety invariants

- Agents must never merge PRs.
- Agents must never commit or push directly to the configured base branch.
- The exec guard is accident prevention, not a sandbox; do not document it as a security boundary.
- PR setup commands default to `never` because dependency installation can execute untrusted code.

## Style

- TypeScript strict mode, ESM, Node built-ins where practical.
- Use argument arrays for git/gh invocation; do not interpolate untrusted values into shell commands.
- Keep tests offline and deterministic. Use temp git repositories and fake `gh` executables.
- Update README/docs/examples/schema/skills/templates/tests/changelog together when public behavior changes.
- Issue/PR/community templates, workflow labels, CODEOWNERS, package artifact contents, and documentation links are contract-tested metadata; keep them consistent.
