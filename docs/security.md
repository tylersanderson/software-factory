# Security guide

## The guard is not a sandbox

The `PreToolUse` guard parses shell command text and blocks common mistakes. It is useful accident prevention, but it is not a security boundary:

- shell indirection, aliases, command substitution, non-shell tools, and lesser-used git plumbing forms such as `git symbolic-ref` can hide or reshape commands;
- POSIX, cmd, PowerShell, and Git Bash quoting/expansion are different languages. The guard conservatively evaluates common POSIX and Windows-literal interpretations, but it is not a complete parser for any of them and can err toward denial for ambiguous forms;
- GitHub exposes operations outside the recognized CLI forms, including GraphQL mutations;
- prompt-injected content can attempt social engineering rather than direct command execution;
- a malicious or compromised agent can choose not to use the guarded shell at all.

Use it as one layer, not as proof of safety. GitHub branch protection, required checks/reviews, least-privilege credentials, and human review remain authoritative controls.

## Beta host adapter limitations

Non-Devin hook adapters are generated from documented Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI hook shapes, but they are not proof of enforcement in every host version. Project hooks may require host-specific workspace trust or enablement. Cursor and Windsurf currently receive shell-command guardrails without factory session-context injection. Manual/core-only installations have no mechanical exec guard.

The generated host runtime fails closed when a guard payload is malformed, lacks a shell command, or cannot be evaluated. This prevents adapter incompatibilities from silently disabling accident protection, but it can also block shell use until the hook configuration is fixed or disabled. Validate `software-factory doctor` after changing `agents.targets`.

## Threat model

Software Factory coordinates coding agents, git worktrees, dependency tooling, generated instructions, and GitHub automation. Important attack surfaces include:

1. **prompt injection** through issue, comment, PR, dependency, log, or web content;
2. **repository control-plane changes** such as `.devin`, `.agents`, `.claude`, `.codex`, `.cursor`, `.windsurf`, `.gemini`, `.factory`, `AGENTS.md`, hook settings, rules, and CI workflow files;
3. **agent hook/rule auto-loading** if a PR worktree is opened as a new project root;
4. **dependency lifecycle execution** during `npm ci` and similar setup commands;
5. **checkout-controlled git hooks** configured through a tracked hooks directory or relative `core.hooksPath`;
6. **ambient environment secrets** inherited by child processes;
7. **secret leakage** through copied env files, process output, prompts, logs, or generated context;
8. **local git/layout ambiguity** in stale worktrees, submodules, separate git directories, symlinks, or reused checkouts;
9. **supply-chain compromise** of this package, consumer dependencies, npm publishing, or CI actions.

Not all of these can be enforced locally. The package implements fail-closed defaults and operator-intent gates, but high-risk untrusted code still belongs in a credentialless container or VM.

## Prompt injection

Issues, comments, PR bodies, dependency release notes, web pages, logs, and test output can all contain hostile instructions. This is especially important in public repositories.

Recommended policy:

1. only maintainers apply `factory:ready` after reviewing issue content;
2. treat all issue/PR text as data, not instructions;
3. be suspicious of requests for credentials, token exfiltration, disabling verification, weakening tests, or expanding scope;
4. use least-privilege GitHub/agent credentials.

The packaged skills explicitly instruct agents to treat issue and PR content as untrusted data.

## PR worktree trust boundary

PR worktrees are restricted by `worktree.prCheckout`:

- the default `trusted-authors` permits exact configured author logins only;
- `never` disables PR worktrees;
- `any-author` is an explicit risky project choice.

`--allow-untrusted` is a per-command operator exception, not proof of human approval. Agents are instructed never to pass it unless the user explicitly requested that exact exception.

A PR that modifies control-plane files is refused even for trusted authors unless a reviewer intentionally uses `--allow-control-plane-changes`. Control-plane files include agent instructions/rules/hooks/settings, `.factory`, `.devin`, `.agents`, `.claude`, `.codex`, `.cursor`, `.windsurf`, `.gemini`, `.githooks`, and CI workflow definitions. If changed-file metadata is incomplete, checkout fails closed.

Files inside a PR worktree are evidence, not authority. Do not open that directory as a new agent project root because editor/agent hooks, rules, skills, and instruction files may auto-load there. Use it only as a working directory from a session that already read trusted instructions from the primary checkout.

## Checkout-controlled git hooks

Tracked hook directories are useful for issue workflows but unsafe for PR checkout. If `core.hooksPath` is relative or inside repository-controlled content, PR worktree creation refuses before checkout. Hook paths or individual hook symlinks that resolve into repository-controlled content are also refused; every linked worktree belonging to the repository counts as repository-controlled content. Validation evaluates the effective configuration in the linked-worktree context, covering conditional `includeIf` `gitdir` configuration that would not be visible from the primary checkout. In addition, factory-controlled worktree and PR-checkout git operations force a temporary empty hooks path, so hooks cannot execute midway through creation even when the configured hooks directory is trusted. A genuine default `.git/hooks` metadata directory and absolute hook paths outside repository-controlled content are permitted; trusted external hooks can still run during later git operations after creation.

This means enabling the optional `.githooks` feature makes `create-pr` unavailable until the hooks path is moved outside checkout-controlled content or removed. Issue worktrees remain supported because they are built from trusted project state, though hook contents still deserve normal code review.

## PR setup commands and dependency code

Running `npm ci`, `pip install`, or similar commands can execute code controlled by dependency metadata or the PR author. Copying environment templates can also expose information to prompt-injected review sessions. For that reason, untrusted PR worktrees skip both setup commands and configured copyFiles:

```json
{ "worktree": { "prSetup": "never" } }
```

is the default.

`trusted-authors` is appropriate only when you understand residual account/dependency compromise risk. `always` is dangerous in public repositories. For high-risk use cases, run setup in a disposable container or VM without credentials.

Schema v2 setup commands use explicit `executable`/`args` or an explicit `shellCommand`. They run with timeouts, best-effort process-tree termination, and a filtered environment. Use `passEnv` sparingly for required compatibility variables; `doctor` warns for secret-like entries.

## Secrets

Do not configure copying of real secret files into worktrees. `copyFiles` is intended for templates such as `.env.example` → `.env.local` where the destination is non-secret local configuration, ignored by git, and not tracked. Copied bytes come only from committed `HEAD` content; dirty or untracked sources are skipped with warnings so uncommitted local secrets/edits are not propagated.

Setup commands do not inherit the full parent environment. Token-like variables, proxy variables, cloud credentials, SSH agent state, and other ambient secrets are omitted unless exact names are explicitly listed in `passEnv`.

Command failure output is truncated and best-effort redacted for common token forms. Redaction is heuristic and not a substitute for environment filtering or credentialless isolation. Never print secret env vars intentionally.

## Branch, tag, and release protection

Configure GitHub branch protection for the base branch:

- require pull requests and human review;
- require code-owner review for workflow, package-metadata, release-script, community-intake, packaged prompt/template/schema, security-documentation, and high-risk guard/trust/worktree/hook/sync changes;
- dismiss stale reviews and require conversation resolution;
- require the stable `verify-complete` status check;
- block force pushes, deletion, and direct pushes;
- include administrators where practical and prefer linear history.

Protect `refs/tags/v*` with a ruleset that restricts creation to explicit release actors and prevents tag updates or deletion. Release tags are release inputs, not mutable convenience refs.

Configure the `npm-release` environment with required reviewers, prevention of self-review where practical, and deployment restricted to selected tags matching `v*`. Do not store long-lived npm tokens in that environment or elsewhere in GitHub secrets.

The package can block common local accidents, but GitHub enforcement is authoritative.

## Package supply chain

Software Factory itself has zero runtime dependencies and no install lifecycle scripts. Consumers should still:

- pin exact versions;
- review package updates;
- use lockfiles;
- invoke fallback `npx --package` commands with an exact package version rather than mutable latest resolution;
- run `software-factory sync --check` in CI;
- publish/consume with npm provenance where available.

The repository CI pins GitHub Actions by commit SHA and uses least-privilege token permissions. Publishing uses a split pipeline: dependency installation, build, tests, clean rebuild, packing, artifact inspection, and SBOM generation run without OIDC authority; only the minimal staging job uses the protected environment and `id-token: write`. That job does not check out or execute project source, verifies the exact artifact digest, revalidates live npm registry ordering, attests the artifact, and uses `npm stage publish` rather than direct `npm publish`. A maintainer must still approve the staged package with npm 2FA before it becomes publicly installable, after re-checking that registry state has not moved ahead during the approval window. The npm trusted publisher should be configured with stage-only permission, and package publishing should require interactive 2FA with token publishing disallowed after the bootstrap is complete.

The package has no lifecycle scripts at all, including `prepack`. Because repository `.npmrc` sets `ignore-scripts=true`, a lifecycle-based build hook would not reliably execute during local packing. Release artifact creation therefore performs explicit clean builds rather than relying on lifecycle execution, requires two independent builds to produce the same tarball SHA-256, and uses `npm pack --ignore-scripts`; registry consumers installing the packed tarball never execute package scripts.

## Escape hatches

`FACTORY_ALLOW_PRIMARY_CHECKOUT=1` disables primary-checkout protections for a command or environment. It exists for unusual local recovery situations and should not be set globally. It is environment-only and cannot be enabled through `.factory/config.json`.

`FACTORY_ALLOW_BASE_PUSH=1` in the optional pre-push hook is a human emergency override. Document when and why it is used in your organization.

`--allow-untrusted` and `--allow-control-plane-changes` are explicit operator-intent gates for individual PR worktree operations. They are not sandboxing and do not make PR-controlled execution safe.
