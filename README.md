# software-factory

`@tylersanderson/software-factory` is an opinionated **human-in-the-loop software factory harness** for coding agents.

It packages a repeatable issue-to-PR workflow:

```text
spec:draft → factory:ready → factory:in-progress → factory:in-review → human merge
```

The workflow combines structured specifications, isolated git worktrees, deterministic verification gates, independent review, and mechanical guardrails against common accidents such as direct pushes to the base branch or agent-initiated PR merges.

## What it is

- a small CLI for creating and cleaning issue/PR worktrees;
- an installer/sync system for agent skills and Devin hook integration;
- a project adapter driven by `.factory/config.json`;
- a guard that blocks common destructive or collision-prone git/GitHub commands;
- a set of generalized agent skills: `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review`.

## What it is not

- **not a sandbox or security boundary** — the guard is accident prevention, not protection against a malicious or prompt-injected agent;
- not an autonomous background agent service, daemon, or dashboard;
- not a replacement for CI, code review, or GitHub branch protection;
- not an auto-merge system;
- not a guarantee that agent-generated code is correct.

## Requirements

- Node.js 22.14 or newer for the CLI and hook runtime;
- git 2.36 or newer;
- GitHub CLI (`gh`) for issue/PR metadata, labels, and PR worktree checkout;
- a GitHub-hosted git repository for the full workflow.

The core CLI is agent-agnostic. The included hook and skill installation currently targets Devin-compatible project layouts, while the worktree commands can be used independently.

## Quick start

In a Node project:

```bash
npm install --save-dev --save-exact @tylersanderson/software-factory
npx software-factory init
npx software-factory labels create
npx software-factory doctor
```

For a non-Node project, install globally or run through `npx --package`:

```bash
npm install --global @tylersanderson/software-factory@0.1.0
software-factory init
software-factory doctor

# or without a global install:
npx --package @tylersanderson/software-factory@0.1.0 software-factory init
```

`labels create` ensures the factory lifecycle labels plus the standard `bug`/`enhancement` type labels. The type labels are intentional: the packaged issue templates apply them and branch-type inference uses them when present. `init` writes `.factory/config.json` and syncs managed files:

```text
.factory/config.json       project-owned adapter configuration
.factory/context.md        generated operating contract for agents
.factory/manifest.json     managed-file ownership/hashes
.factory/runtime/          generated hook runtime; do not edit
.agents/skills/            factory-spec/run/triage/review skills
.devin/hooks.v1.json       merged Devin hook configuration
AGENTS.md                  managed factory instruction block
```

Commit these files. They are part of the project's reviewable workflow contract.

Interactive `init` asks before adding detected `.env.example` copy rules or `npm ci` setup commands, defaulting to no. With `--yes`, those behaviors are not silently enabled; pass explicit `--copy-config` and/or `--setup-commands` only when you have decided they are safe. After installation, init prints remaining readiness gaps rather than requiring you to infer them from `doctor` separately.

## Typical workflow

### 1. Refine an idea

```text
/factory-spec 123
```

The agent inspects the actual project, resolves ambiguity, proposes testable acceptance criteria, and only after confirmation moves the issue to `factory:ready`.

### 2. Implement the issue

```text
/factory-run 123
```

The agent claims the issue, creates an isolated sibling worktree, implements and verifies within a bounded repair budget, runs independent `/factory-review`, and opens a PR linking `Closes #123`.

### 3. Human review and merge

Agents never merge. A human reviews the PR, waits for required checks, and merges.

### 4. Clean up

```bash
software-factory worktree clean 123
```

## CLI overview

```text
software-factory init [options]
software-factory doctor [--json]
software-factory sync [--check] [--dry-run] [--force] [--package-scripts]
software-factory worktree create <issue> [slug] [prefix] [--json]
software-factory worktree clean <issue>
software-factory worktree create-pr <pr> [--json] [--allow-untrusted] [--allow-control-plane-changes]
software-factory worktree clean-pr <pr>
software-factory labels create [--dry-run]
software-factory port issue <number>
software-factory port pr <number>
```

### CLI invocation in Node projects

When `package.json` is present, `init` adds `factory:worktree*` npm script aliases unless `--skip-package-scripts` is used. `sync --package-scripts` performs the same conservative merge later. Existing aliases with different values — including legacy project-specific factory scripts — are reported as conflicts rather than overwritten. If the aliases are already correct, `package.json` is left byte-for-byte unchanged; when missing aliases must be added, the file is serialized as JSON and the resulting diff should be reviewed.

Generated `.factory/context.md` then tells agents to use those aliases, for example `npm run factory:worktree -- 123`. If aliases are skipped, local-package consumers use `npx software-factory ...`; non-Node projects use the globally installed `software-factory` binary or an explicit `npx --package @tylersanderson/software-factory@<exact-version> software-factory ...` invocation.

Worktrees are siblings of the primary checkout:

```text
repo/
repo-wt-123/       # issue 123
repo-wt-pr-456/    # PR 456
```

The CLI allocates stable local E2E/dev port suggestions:

- primary checkout: `3100`
- issue `n`: `3101 + (n % 90)`
- PR `n`: `3201 + (n % 90)`

## Configuration

The project adapter lives in `.factory/config.json`. A typical Node project:

```json
{
  "schemaVersion": 2,
  "baseBranch": "main",
  "verifyCommand": "npm run verify",
  "verificationGuidance": ["Run targeted tests for changed behavior."],
  "projectDocs": ["AGENTS.md"],
  "worktree": {
    "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }],
    "setupCommands": [
      {
        "executable": "npm",
        "args": ["ci"],
        "ifFileExists": "package-lock.json",
        "ifMissing": "node_modules"
      }
    ],
    "prCheckout": "trusted-authors",
    "prSetup": "never",
    "trustedPrAuthors": []
  },
  "risk": {
    "label": "risk:high",
    "paths": []
  },
  "maintenance": {},
  "review": { "required": true, "skill": "factory-review" },
  "maxRepairCycles": 3
}
```

See [docs/configuration.md](docs/configuration.md) for the full reference and [examples/](examples/) for Node and non-Node examples.

## Upgrades and drift detection

Managed files are versioned and hashed in `.factory/manifest.json`.

```bash
software-factory sync          # update managed files after upgrading the package
software-factory sync --check  # CI-friendly drift check
software-factory sync --force  # overwrite user-modified managed files intentionally
```

The syncer preserves unrelated Devin hooks and uses a marked block in `AGENTS.md`. It refuses to overwrite unrecognized files inside managed skill/runtime directories unless `--force` is explicit.

## Security notes

- Keep `worktree.prSetup` at `never` unless you understand that dependency installation in a PR checkout can execute PR-controlled code.
- PR checkout is limited to trusted authors by default. `--allow-untrusted` and `--allow-control-plane-changes` are explicit per-command operator exceptions, not sandboxing.
- PRs that modify agent instructions, hooks, rules, `.factory`/`.devin`/`.agents` files, or CI control files are refused unless explicitly approved after human review.
- Tracked/relative `core.hooksPath` configurations are incompatible with PR worktree creation and fail closed. Factory-controlled PR checkout also forces a temporary empty hooks path and uses a detached HEAD, avoiding checkout-time hook execution and local PR branch leaks.
- Use GitHub branch protection and required checks in addition to the local guard.
- Treat public issue and PR text as prompt-injection input. Maintainers should review content before applying `factory:ready`.
- Do not configure copying of real `.env` files, credentials, or key material into worktrees.
- `FACTORY_ALLOW_PRIMARY_CHECKOUT=1` is an escape hatch for primary-checkout protections; use it only intentionally.

See [SECURITY.md](SECURITY.md) and [docs/security.md](docs/security.md).

## Development

```bash
npm ci
npm run verify
```

The verification gate runs formatting, lint, typecheck, build, tests, and a packed-tarball smoke test.

## License

MIT — see [LICENSE](LICENSE).
