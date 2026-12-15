## Software factory workflow

This repository uses `@tylersanderson/software-factory` for issue-to-PR agent work.

- Work queue: `spec:draft` → `factory:ready` → `factory:in-progress` → `factory:in-review` → human merge. Use `factory:needs-human` when blocked or after the configured repair limit.
- Agents must never merge PRs and must never commit or push directly to `{{baseBranch}}`.
- Use the issue/PR worktree command shown in `.factory/context.md` before `/factory-run` or `/factory-triage`.
- Read `.factory/context.md` for project-specific verification commands, high-risk paths, documentation, and maintenance notes.
- Before opening a factory PR, run the configured verification gate and the independent `/factory-review` skill.
