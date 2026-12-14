# Contributing

Thanks for improving Software Factory.

## Development setup

```bash
npm ci
npm run verify
```

Use Node 22.14 or newer. The package has no runtime dependencies; do not add one without a strong reason.

## Expectations

- Keep the CLI deterministic and agent-agnostic.
- Keep Devin-specific behavior in hook/prompt assets rather than the core worktree/guard logic.
- Write tests before or alongside behavior changes.
- Do not weaken the human-only merge boundary.
- Do not present the exec guard as a sandbox.
- Keep project-specific framework knowledge out of generic skills.
- Preserve zero-runtime-dependency installation and avoid install lifecycle scripts.

## Pull requests

- explain the problem and why the chosen approach is appropriate;
- include tests for behavior changes;
- update docs when commands, configuration, or security semantics change;
- run `npm run verify` locally.
