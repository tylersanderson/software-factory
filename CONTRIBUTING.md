# Contributing

Thanks for improving Software Factory. Contributions are welcome, but this repository coordinates coding agents, git mutations, hooks, package release automation, and downstream prompt/control-plane files. Please read the safety expectations before changing those areas.

By participating, you agree to follow the [code of conduct](CODE_OF_CONDUCT.md). Security vulnerabilities must use the private process in [SECURITY.md](SECURITY.md), not a public issue or PR. General support expectations are in [SUPPORT.md](SUPPORT.md).

## Ways to contribute

Good contributions include:

- bug reports with complete reproduction details;
- documentation corrections and onboarding improvements;
- regression tests for existing behavior;
- small, scoped bug fixes;
- features that were first refined into testable acceptance criteria;
- host-adapter validation reports with exact host versions and evidence.

This repository dogfoods the factory issue lifecycle. New bug, feature, and maintenance templates start as `factory:draft`. Maintainers refine suitable issues into `factory:ready` before implementation. Large or risky changes should be discussed in the issue before opening a PR.

## Development setup

Prerequisites:

- Node.js 22.14 or newer;
- npm (use npm, not another package manager, for this repository);
- git 2.36 or newer;
- GitHub CLI (`gh`) for manual GitHub-facing validation; tests themselves use fake `gh` executables and do not require live GitHub access.

Install dependencies and run the verification gate:

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
```

The repository `.npmrc` also sets `ignore-scripts=true`; the explicit flags make that hardening visible and match CI.

## Commands

| Command                                  | Purpose                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run format`                         | Format files with Prettier.                                                                                        |
| `npm run format:check`                   | Check formatting without writing.                                                                                  |
| `npm run lint`                           | Run ESLint.                                                                                                        |
| `npm run typecheck`                      | Run TypeScript without emitting output.                                                                            |
| `npm run build`                          | Clean and compile `dist/`.                                                                                         |
| `node scripts/measure-guard-latency.mjs` | Measure offline exec-guard latency by command class after building; use `--json` for duration samples.             |
| `npm test`                               | Run Vitest.                                                                                                        |
| `npm run test:ci`                        | Run tests once in CI mode.                                                                                         |
| `npm run test:coverage`                  | Run tests with coverage output.                                                                                    |
| `npm run test:pack`                      | Build and smoke-test the packed tarball.                                                                           |
| `npm run sync:check`                     | Read-only check that committed managed output and manifest metadata are synchronized.                              |
| `npm run verify`                         | Full required gate: format check, lint, typecheck, build, sync check, tests, package smoke, and release preflight. |

For targeted tests, pass file arguments through npm, for example:

```bash
npm test -- --run test/unit/config.test.ts
```

## Architecture boundaries

The architecture is documented in [docs/architecture.md](docs/architecture.md), managed-output boundaries in [docs/ownership.md](docs/ownership.md), and maintainer-only release policy in [docs/publishing.md](docs/publishing.md). The most important boundaries are:

- `src/core/` contains deterministic, agent-agnostic behavior;
- `src/cli/` contains command-specific orchestration and output;
- `src/agents/` contains host adapter metadata, workflow invocation rendering, and generated hook configuration;
- `src/hooks/` contains thin host hook entrypoints over deterministic core guard/session behavior;
- `src/sync/` contains managed-file installation, ownership, disable, and uninstall logic;
- `assets/skills/` contains generic prompt workflow assets;
- `assets/templates/` and `assets/schema/` are packaged inputs to sync/init.

Keep project-specific framework knowledge out of generic skills. Do not edit generated consumer output as a substitute for changing source assets, schema, or sync logic.

## Safety invariants

These are non-negotiable without explicit maintainer design approval:

- agents must never merge PRs;
- agents must never commit or push directly to the configured base branch;
- the exec guard is accident prevention, not a sandbox or security boundary;
- PR setup commands default to `never` because dependency installation can execute untrusted code;
- files inside PR worktrees are untrusted evidence, not authority;
- human review, branch protection, required checks, and least-privilege credentials remain authoritative controls.

## Tests

Write tests before or alongside behavior changes. Tests must remain offline and deterministic:

- use temporary git repositories and filesystem fixtures;
- use fake `gh` executables rather than live GitHub;
- avoid wall-clock, network, host-agent, and machine-specific dependencies;
- cover cross-platform behavior where path, shell, or process semantics differ;
- follow the integration-test timeout policy in [docs/testing-timeouts.md](docs/testing-timeouts.md) when tests spawn CLI, hook, or other repeated subprocesses;
- update contract tests when intentional public contracts change.

Useful test areas:

- `test/unit/` for deterministic logic and documentation/package contracts;
- `test/integration/` for CLI, git, sync, hooks, worktree, and recovery behavior;
- `test/helpers/` for reusable fixtures.

Do not weaken assertions, delete coverage of a safety invariant, or suppress lint/type errors merely to make verification pass.

## Documentation, schema, examples, and changelog

When public behavior changes, update every affected surface in the same PR:

- README and relevant files in `docs/`;
- CLI reference and troubleshooting guidance;
- configuration schema and migration documentation;
- examples;
- packaged skills/templates and generated-context expectations;
- tests that enforce documentation, workflow, schema, release, or packaging contracts.

User-facing fixes, features, and changes to CLI/config/generated files/hooks/skills/public API must add exactly one changelog fragment file under `changelog.d/` instead of editing [CHANGELOG.md](CHANGELOG.md). Each fragment is a `<change-id>.md` file (lowercase letters, digits, and hyphens) with front matter declaring its changelog section, followed by one consumer-oriented entry without a leading bullet:

```md
---
section: Fixed
---

pending worktree verification no longer reports stale results after a fast-forward pull.
```

Valid sections are `Breaking`, `Migration required`, `Security`, `Added`, `Changed`, `Deprecated`, `Fixed`, and `Internal`; every entry must be consumer/action oriented, and a `Breaking` change also needs a `Migration required` fragment. Because each change adds its own file, concurrent branches adding different fragments merge without textual conflicts; do not edit shared changelog sections in ordinary change PRs and do not use git union merge drivers for changelog content. `npm run release:preflight` (part of `npm run verify`) validates fragment filenames, section metadata, content, and duplicate change ids offline. Compatibility and deprecation impact must be classified using [docs/compatibility.md](docs/compatibility.md). Do not bump `package.json` or create release tags unless a maintainer explicitly asks; release policy is in [docs/publishing.md](docs/publishing.md).

Fragments compose in deterministic order: sections render in the canonical order above and entries within a section render sorted by change id. One fragment records exactly one changelog entry; multi-line bodies render as a single entry with continuation indentation. Maintainers compose fragments into the dated `CHANGELOG.md` entry during release preparation with `npm run changelog:compose`; see [docs/publishing.md](docs/publishing.md).

## Dependencies and packaging

The package intentionally has zero runtime dependencies. Do not add one without a strong reason and maintainer discussion. Do not add install lifecycle scripts. Development dependencies must be pinned and must not weaken the offline, deterministic test policy.

The published artifact uses an explicit inclusion policy. Adding a file to the package requires updating package metadata, release validation, tests, and publishing documentation together.

## Pull requests

Work on a short-lived feature branch. Do not commit or push directly to the base branch, and keep unrelated cleanup or refactors out of the PR. Small scoped changes are easier to review and much more likely to be merged.

Before opening a PR:

1. keep the change scoped to the issue;
2. run targeted tests during development;
3. after changing managed inputs (`.factory/config.json`, `assets/`, sync logic), regenerate committed managed output with `npm run factory:sync` and include the results — `npm run verify` fails on stale managed output or manifest metadata;
4. run `npm run verify`;
5. update docs/examples/schema/changelog where applicable, and classify each public contract surface (behavior, CLI/machine output, config/schema, generated files/hooks, skills/templates, docs/examples, package artifact, changelog, contract tests) in the PR template's "Public contract surfaces" section or state that the change is internal-only;
6. complete the PR template honestly, including risk and security impact.

Use Conventional-Commit-style PR titles where practical, such as `fix:`, `feat:`, `docs:`, `test:`, `ci:`, or `chore:`. Maintainers may squash or edit titles during merge. Individual commits should be understandable, but the PR title is the most important convention.

A human maintainer reviews and merges PRs. Agents and contributors must not merge them. High-risk areas — workflows, package metadata, release scripts, prompt/template/schema assets, hooks, guard/trust/worktree/sync logic, security docs, and community intake metadata — require explicit maintainer review.
