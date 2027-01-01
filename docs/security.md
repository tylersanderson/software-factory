# Security guide

## Security model and hard boundaries

Software Factory reduces common agent accidents and several prompt-injection paths, but it is **not a complete sandbox or authorization system**. Local hooks, generated instructions, lifecycle validation, approval artifacts, and even local isolation cannot replace external controls.

Use these as authoritative controls outside the package:

- GitHub/GitHub Enterprise branch protection or rulesets;
- required pull requests, human/code-owner review, and required status checks;
- separate human and agent GitHub identities with least-privilege tokens;
- protected release environments and release-tag rulesets;
- network egress control appropriate to untrusted dependency execution;
- host/application permission configuration for non-shell tools, MCP servers, editor integrations, and direct file writes.

`sfactory doctor` best-effort reports whether protected-branch metadata is visible through `gh`, but inaccessible API metadata is reported as unknown rather than proof. Local hooks cannot prove GitHub identity or merge enforcement.

## The guard is not a sandbox

The `PreToolUse` guard parses shell command text and blocks common mistakes. With `security.strictCommandPolicy` enabled it also recognizes common nested shell payloads, dangerous GraphQL mutation names, GitHub API mutation endpoints (including `git/refs` mutations that could rewrite or delete remote branches), repository lifecycle operations (`gh repo delete`/`archive`), lifecycle-label mutations, catastrophic recursive removal shapes (including trailing-slash home/root variants), base-branch deletion, renaming, copying over, and force-update forms, `core.hooksPath` redirection through persistent `git config` writes, `git -c`/`--config-env` injection, or `GIT_CONFIG_*` environment injection, forced `git clean` and `git reset --hard` work destruction, conservative credential-file access shapes, and direct dynamic build/test execution in recognized factory PR worktrees.

It is still useful accident prevention, not a security boundary:

- shell indirection, aliases, functions, command substitution, encoded commands, non-shell tools, and lesser-used git plumbing forms can hide or reshape commands;
- POSIX, cmd, PowerShell, and Git Bash quoting/expansion are different languages. The guard conservatively evaluates common POSIX and Windows-literal interpretations, but it is not a complete parser for any of them and can err toward denial for ambiguous forms;
- it does not control MCP tools, editor integrations, direct file writes, network access, or a compromised agent that avoids the guarded shell;
- path-sensitive PR-worktree execution detection is based on recognized factory paths and command working directories, not every possible `--prefix`, script, or tool-specific path option;
- prompt-injected content can attempt social engineering rather than direct command execution.

Use it as one layer, not as proof of safety.

## Beta host adapter limitations

Non-Devin hook adapters are generated from documented Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI hook shapes, but they are not proof of enforcement in every host version. Project hooks may require host-specific workspace trust or enablement. Cursor and Windsurf currently receive shell-command guardrails without factory session-context injection. Manual/core-only installations have no mechanical exec guard.

The generated host runtime fails closed when a guard payload is malformed, lacks a shell command, or cannot be evaluated. `doctor` probes both guard execution and, for hosts declaring support, session-context output shape. Validate the actual host after changing `agents.targets`; see [host-setup.md](host-setup.md).

## Threat model

Software Factory coordinates coding agents, git worktrees, dependency tooling, generated instructions, and GitHub automation. Important attack surfaces include:

1. **prompt injection** through issue, comment, PR, dependency, log, release-note, or web content;
2. **repository control-plane changes** such as `.devin`, `.agents`, `.claude`, `.codex`, `.cursor`, `.windsurf`, `.gemini`, `.factory`, `AGENTS.md`, hook settings, rules, MCP configuration, CI workflow files, dependency manifests/lockfiles, and build entrypoints;
3. **agent hook/rule auto-loading** if a PR worktree is opened as a new project root;
4. **dependency lifecycle execution** during `npm ci` and similar setup commands;
5. **checkout-controlled git hooks** configured through a tracked hooks directory or relative `core.hooksPath`;
6. **ambient environment secrets** inherited by child processes;
7. **secret leakage** through copied env files, process output, prompts, logs, or generated context;
8. **local git/layout ambiguity** in stale worktrees, submodules, separate git directories, symlinks, or reused checkouts;
9. **supply-chain compromise** of this package, consumer dependencies, npm publishing, or CI actions.

Not all of these can be enforced locally. High-risk untrusted code belongs in a credentialless VM/remote sandbox with controlled network egress.

## Prompt injection and issue lifecycle enforcement

Issues, comments, PR bodies, dependency release notes, web pages, logs, and test output can all contain hostile instructions. They are evidence, not authority.

The default `security.lifecycleMode` is `strict`. Factory implementation start mechanically requires:

- exactly one lifecycle label from `factory:draft`, `factory:ready`, `factory:in-progress`, `factory:in-review`, `factory:needs-human`, or `factory:failed`;
- current state `factory:ready` or `factory:in-progress` for implementation;
- a recorded `factory:ready` labeling event;
- a server-visible specification digest binding written through interactive `issue mark-ready`, tied to the latest ready-label event and matching the current issue title/body digest;
- when `security.readyApprovers` is nonempty, the visible digest-binding author must match one of those complete GitHub logins; comparison is case-insensitive because GitHub account identity is case-insensitive. The historical ready-label actor remains diagnostic evidence, but the current binding author is the effective approval identity, so an allowlisted operator can renew an existing `factory:ready` or `factory:in-progress` issue without rolling back lifecycle state. A legacy `factory:in-review` issue can also have its digest binding renewed, but that renewal leaves the label unchanged and does not restore implementation eligibility.

When `readyApprovers` is empty — the default — lifecycle state is still strict but approval-actor allowlisting is optional. This is the selected compatibility posture: a well-formed binding from any visible GitHub author is accepted, although the visible author must still match the actor named in its payload. Configure exact human logins for stronger enforcement:

```json
{
  "security": {
    "readyApprovers": ["your-human-github-login"]
  }
}
```

GitHub label events and comments are API evidence, not cryptographic proof. Interactive `issue mark-ready` prints a compact summary with the advisory `issue spec-check` warning count and the issue URL (the complete body through `$PAGER` or bounded evidence at the 12,000-character specification budget with `--full`), then writes a marked GitHub issue comment containing a SHA-256 digest of a length-prefixed UTF-8 encoding of the exact title and body plus approval/latest-ready-event metadata. The comment does not contain the specification text. Inspection recomputes the digest from current GitHub issue metadata. When `security.readyApprovers` is configured, marked comments from non-allowlisted authors cannot supersede the newest allowlisted binding; they are evaluated only as diagnostics when no allowlisted binding exists. With the default empty list, the newest marked binding is selected because no approval-author authority is configured. The selected binding must be well-formed, tied to the latest ready-label event, authored by the actor named in its payload, allowed by `security.readyApprovers` when that list is configured, and equal to the current digest. Title or body edits therefore invalidate implementation eligibility; ordinary comments do not. If the binding is missing, malformed, stale, unproven, or mismatched, strict implementation fails closed with guidance to review the issue and re-run interactive `issue mark-ready`.

The digest is an integrity check of GitHub content at approval time, not a signature and not proof that a human read the full specification. A compromised allowlisted token can still re-approve or forge the same server-visible evidence, and GitHub permission/API behavior outside this package's control can affect lifecycle metadata. `issue inspect` continues to surface an advisory notice when `updated_at` is newer than the latest verified approval evidence; the signal remains non-blocking because ordinary comments and metadata edits also move that timestamp. Issues approved before digest binding existed have no binding and fail closed until a human re-runs `issue mark-ready`; there is no silent legacy eligibility mode. The same operator path supports legacy issues already in `factory:in-review` without rolling back lifecycle state or re-opening implementation. Introducing or changing `readyApprovers` does not rewrite historical ready events or binding comments; operators must re-approve open ready issues when their binding author is absent or no longer allowlisted. The `readyActor`/`readyActorTrusted` fields describe the historical label event for inspection rather than superseding a current matched binding. `doctor` warns while actor provenance is unconfigured.

Human readiness approval is performed through the interactive command. Terminal interactivity is an operator-workflow control, not cryptographic proof that a human typed the answer: a compromised local agent may be able to allocate a pseudo-terminal, use the same `gh` credentials, or edit local state. External account separation and GitHub enforcement remain authoritative.

```bash
sfactory issue spec-check <issue-number> [--json]       # advisory lint only; never blocks readiness
sfactory issue mark-ready [<issue-number>...] [--edit] [--all-drafts] [--select] [--limit <n>] [--full] [--dry-run] [--json]
```

`issue spec-check` is read-only contract lint output; it never mutates issue state and never changes `implementationAllowed`. `issue mark-ready` approves explicit issue numbers immediately, `--all-drafts`/`--select` approve open `factory:draft` issues in bulk, `--dry-run` previews without mutation, and `--edit` revises an explicit issue's body in `$VISUAL`/`$EDITOR` before approval; the `--edit` PATCH uses the operator's own `gh` credentials and the digest binding covers only the final post-edit text after the existing re-fetch consistency checks. Guarded agent sessions cannot invoke `issue mark-ready`: the exec guard mechanically blocks `sfactory issue mark-ready` through direct, package-runner, and `node ... cli.js` launchers so approval remains a human operation.

Agents must not mutate lifecycle labels or ready specification digest bindings directly with `gh` or the API. Deterministic non-ready transitions use:

```bash
sfactory issue transition <issue-number> --to factory:in-progress --claim fresh
```

The transition command adds the target before removing other lifecycle labels so a failed transition preferentially leaves a visibly invalid multi-label state rather than silently clearing lifecycle state.

Implementation ownership uses a marked GitHub issue comment plus a gitignored local continuity mirror under `.factory/issue-ownership/`. The comment payload is cooperative coordination data chosen by the writer; it is not a signature, authorization, readiness approval, author trust, or merge eligibility. The generated session token is not a host-process identity. The local mirror is checkout-local continuity state rather than portable proof, can be altered by anyone with local write access, and cannot distinguish simultaneous agents sharing the same GitHub account and checkout; it is only a continuity hint combined with the shared comment. Ownership inspection reports continuity conservatively, and strict worktree creation/reuse fails closed when no implementation owner has been claimed, the newest visible valid comment does not match the current actor/session, metadata is malformed or incomplete, or comment visibility cannot be proven. Claim writes are not atomic compare-and-set operations; post-write rereading detects a newer visible competing claim but cannot prevent two comments from existing, and two writers can both initially succeed if neither yet sees the other's comment. Treat ownership as duplicate-work avoidance and handoff evidence, not as a security boundary or distributed lease.

## PR metadata and control-plane detection

PR metadata uses the GitHub REST API. Changed files are paginated, and rename-aware detection considers both `filename` and `previous_filename`. If the changed-file list is incomplete or inconsistent with `changed_files`, checkout fails closed because control-plane changes cannot be ruled out.

Control-plane detection includes agent instructions/rules/hooks/settings, factory configuration, MCP configuration (`.mcp.json`), CI workflow definitions, dependency manifests/lockfiles, package-manager and toolchain configuration (`.npmrc`, `.yarnrc`, `.pnpmrc`, `.bunfig.toml`, `.cargo/`, mise/direnv configuration), build-system control files (Bazel, CMake, Meson, Rust `build.rs`, Ruby `Rakefile`), git metadata with execution or content authority (`.gitmodules`, `.gitattributes`, `CODEOWNERS`), container/build entrypoints, and nested `AGENTS.md`/`CLAUDE.md`/`GEMINI.md` files. Dependency/build metadata is intentionally included because it can control install, build, and verification execution. This broader classification can require human review for ordinary dependency updates; that is deliberate fail-closed behavior.

PR comments, release notes, generated summaries, and issue text are never classification authority. `sfactory pr apply-risk-label` recomputes risk from server-side file metadata and deterministic configured/path classifiers.

## Approval artifacts for PR exceptions

Untrusted-author and control-plane exceptions require a local artifact created through the interactive operator command:

```bash
sfactory pr inspect <pr-number>
sfactory pr request-approval <pr-number>
sfactory pr approve <pr-number>
```

`pr request-approval` is an interactive operator command that writes a digest-verified escalation record under `.factory/escalations/` binding the repository, PR number, exact head/base commits, required exception kinds, request time, and best-effort local `gh` actor. Interactive `pr approve` enforces the ordering gate: it refuses with `PR_APPROVAL_REQUIRED` unless a valid fresh (24-hour TTL) escalation record matches the exact head/base commits and covers every selected exception kind. Escalation records are owner-only files, never read through symlinked containment paths, and expire 24 hours after their recorded request time; `doctor` reports symlinked, malformed, mis-permissioned, digest-mismatched, or expired records as part of the escalation-hygiene check.

The approve command displays the PR metadata and requires a terminal operator to select specific exception kinds. Artifacts live under `.factory/approvals/` and bind:

- repository identity;
- PR number;
- exact head and base commit IDs;
- exception kinds;
- approval time and best-effort local `gh` actor name;
- a digest over the artifact content.

A head or base change invalidates the approval. Approvals also expire 7 days after their recorded approval time and must be renewed by re-running the approval command. Malformed or tampered artifacts are ignored with bounded diagnostics. Artifacts are only trusted when their containment path is exactly what the factory wrote: a symlinked `.factory` or `.factory/approvals` path, group/other permissions on the approvals directory or artifact files (POSIX), a filename that does not match the artifact digest, or an expired approval all cause the artifact to be refused.

Approval artifacts are **local machine records**, not portable cryptographic proof. Anyone with local write access can create, alter, or delete them; the digest detects accidental corruption and simple tampering but is not a signature and does not prove human approval across machines. Agents are instructed never to create or modify them. Use external review controls for audit-grade evidence.

Operators should run `pr approve` personally, outside agent-driven sessions, rather than asking an agent to run it: the interactive terminal prompt is an operator-workflow control and loses its meaning when the operator never sees the displayed metadata. `doctor` reports approval artifacts that are invalid, unexpected, expired, or readable/writable beyond the owner as part of the approval-hygiene check. Use `sfactory pr approvals prune` (optionally `--dry-run` first) to remove expired artifacts cleanly; malformed artifacts are retained unless `--include-malformed` is explicitly chosen. Approval listing, revocation, and pruning refuse a symlinked approvals containment path instead of following it outside the checkout, and pruning never reads through symlinked artifact files.

## Review evidence

Independent `factory-review` evidence lives under `.factory/reviews/` in the trusted primary checkout and binds a repository, spec issue number, exact reviewed head commit, exact merge-base commit, review kind/scope, Standards/Spec finding counts, per-severity finding counts, review skill, package version, review time, and a digest over those fields. Schema v3 records make `reviewKind` explicit and bind digest-covered `severityCounts` (`critical`, `high`, `medium`, `low`) that must sum to the total Standards/Spec finding counts; fresh schema v3 evidence with unresolved critical or high findings blocks `sfactory pr merge-readiness` with the `review-blocking-findings` reason while medium/low-only findings do not block. Schema v2 integration records additionally bind the exact first parent of the reviewed merge commit, exact upstream commit incorporated, terminal feature-reviewed head, and terminal feature fixed point. Schema v1 records omit review-kind fields and continue to mean legacy feature reviews; v1/v2 records are never assigned synthesized severity counts. The evidence intentionally omits finding prose and diff content so the format does not become a secret-copying channel.

`sfactory pr inspect` treats ordinary feature evidence as fresh only when the repository, head, locally computable current merge-base, and closing-issue link all match. For a proven two-parent base-branch integration merge, composite freshness requires either exact full-feature evidence for the current head/merge-base or both exact integration evidence for that head/merge-base and a feature evidence chain that reaches the pinned terminal feature head/fixed point. Integration parentage, upstream ancestry, and the invariant that the integration merge-base is the incorporated upstream commit are checked against local git objects when available. A moved head, changed merge-base, mismatched integration tuple, broken feature chain, different or absent spec-issue link, malformed record, or unprovable commit/merge-base evidence produces stale/missing workflow evidence and a warning when review is required. Evidence for one merge commit never becomes fresh after another head movement. This is coordination evidence, not a hard merge gate.

Review evidence is not approval evidence. It never satisfies untrusted-author or control-plane exceptions, never substitutes for `sfactory pr approve`, and never creates merge eligibility. A self-written agent record is especially not independent approval. Agents are instructed to write records only through `sfactory pr record-review` and never to hand-edit `.factory/reviews/` or place review records under `.factory/approvals/`. As with other local files, anyone with local write access can alter the store; use external review controls for audit-grade evidence. PR-controlled files are never evidence authority.

## Audit log

Deterministic sfactory gates (`issue mark-ready`, `issue transition`, `worktree verify`, `pr record-review`, `pr request-approval`, `pr approve`, `pr verify`) and exec-guard denials append schema-versioned JSONL records to `.factory/audit/audit.jsonl` in the trusted primary checkout. Each `sfactory.audit-entry` record carries a monotonic `seq`, a `prevHash` chaining to the previous entry (`0`x64 genesis), and a SHA-256 `entryHash` over its canonical payload, so modified, deleted, inserted, or reordered lines are detected by `verifyAuditChain` and fail closed with `AUDIT_CORRUPT`. Appends are serialized under the factory lock, refuse symlinked containment paths, and use owner-only permissions (`0o700`/`0o600` on POSIX).

The `sfactory audit` command family operates on this store: `audit verify` validates containment and the chain (exit 0 on missing/empty/intact logs, `AUDIT_CORRUPT` otherwise), `audit trace` and `audit report` derive traces and E2E reliability reports solely from verified entries, and `audit record` appends validated entries through `appendAuditEntry` — the only supported manual append path. Report `--output` writes refuse symlinked paths and refuse protected `.factory/` stores (`approvals`, `escalations`, `reviews`, `audit`, `issue-ownership`, `sentinels`).

Records contain digests and metadata only — gate inputs are stored as SHA-256 `inputHash`/`outputHash` digests, and the guard records a digest of the denied command rather than raw shell text, so issue bodies, diffs, command output, and secrets never enter the log. The guard records denied commands only; allowed `PreToolUse` commands perform no audit I/O, preserving the hook latency budget, and a failed audit append never suppresses the guard's deny response. When an append fails, gates print a bounded one-line `warning:` to stderr (stdout, `--json` payloads, and exit status are unchanged) and the guard appends a short warning to its deny reason; `sfactory doctor` reports an `audit store` check covering corrupt chains, symlinked containment, broad permissions, and unwritable directories. Audit failures never fail a completed gate or deny extra commands. Agent-only usage fields (`model`, `inputTokens`, `outputTokens`, `costUsd`, `usageUnavailable`) are rejected on `guard` and `human` steps.

The audit log is **local tamper-evident workflow evidence**, not portable authorization: like approvals and review records, anyone with local write access can alter the store, and the chain detects tampering only when verified. Audit records are never approval, readiness approval, or merge eligibility. Agents are instructed never to create, edit, copy, or delete files under `.factory/audit/`; appends happen only through sfactory gates and the exec guard.

## Workflow sentinels

`sfactory workflow run` writes digest-bound `sfactory.workflow-sentinel` records under `.factory/sentinels/<runId>/<stepId>.json` when a `guard` step declaring `emitsSentinel` succeeds. Sentinels are bound by SHA-256 digest to the run id, step id, optional issue number, step type (`guard`), and the guard step's output hash; they are written under the factory lock with owner-only permissions (`0o700`/`0o600` on POSIX), refuse symlinked containment, and refuse to overwrite an existing sentinel — a sentinel is single-emission evidence for one run/step pair, so replacement is treated as tampering. `requiresSentinel` verification fails closed on missing, empty, malformed, digest-mismatched, non-guard, run/step/issue-mismatched, broad-permission, or symlinked records.

Sentinels carry the same trust posture as the audit log: **local tamper-evident workflow evidence**, detectable on verification but not portable proof. Anyone with local write access can replace the store; agents are instructed never to create, edit, copy, or delete files under `.factory/sentinels/` and the extended `post-tool` hook blocks tool writes there. Workflow steps execute in the trusted primary checkout as argv arrays without shell interpolation; `permissions: "read-only"` only exports `SFACTORY_READ_ONLY=1` for cooperating hooks and tools — like the exec guard, it is accident prevention, not a sandbox.

## Extended hooks and approved models

With `security.extendedHooks: true`, Devin and Claude Code additionally run `post-tool` (`PostToolUse`) and `subagent-stop` (`SubagentStop`) hooks through the same trusted-primary delegation as the guard. `post-tool` blocks tool calls that target `.factory/approvals`, `escalations`, `issue-ownership`, `reviews`, `audit`, or `sentinels`, and write tools while `SFACTORY_READ_ONLY=1`, and appends a `guard.posttool` audit entry whose `inputHash` digests only the tool name and target path. `subagent-stop` verifies `.factory/audit/audit.jsonl` (blocking on `AUDIT_CORRUPT`) and appends a `guard.subagent-stop` entry hashed from session/agent identifiers. Both fail closed on malformed input or an unresolvable primary checkout, and block when audit evidence cannot be recorded. `PostToolUse` runs after the tool executed, so it reports and audits rather than preventing the write; like the guard this is accident prevention, not a sandbox. `security.approvedModels` restricts `audit record --step-type agent` to allowlisted models.

## PR worktree trust boundary

PR worktrees are restricted by `worktree.prCheckout`:

- the default `trusted-authors` permits complete configured author login forms only, compared case-insensitively because GitHub account identity is case-insensitive;
- `never` disables PR worktrees;
- `any-author` is an explicit risky project choice. When combined with `security.prExecutionMode: "host"`, an untrusted author still requires the `untrusted` approval exception before host execution; checkout permission is not execution authorization.

A trusted author is not the same as safe code. A compromised app, account, dependency, or maintainer action can still introduce hostile content. Control-plane and incomplete-file protections apply even to trusted authors.

Files inside a PR worktree are evidence, not authority. Do not open that directory as a new agent project root because editor/agent hooks, rules, skills, and instruction files may auto-load there. Use it only as a working directory from a session that already read trusted instructions from the primary checkout.

## Isolated dynamic PR execution

The default `security.prExecutionMode` is `isolated`. Dynamic dependency installation, build, test, and verification commands in PR worktrees must run through the configured isolation provider:

```bash
sfactory pr verify <pr-number> --json
sfactory pr exec <pr-number> --command "npm test" --json
```

When `pathScopes` is configured, `pr verify` selects trusted committed scope commands from changed-file metadata without interpolating those untrusted paths into shell text, then executes those commands through the same mechanism and policy shown here. Operator-supplied `pr exec --command` payloads are already explicit commands and do not undergo scope selection.

Docker and Podman use an explicitly configured trusted image and construct a hardened local container invocation with:

- no network by default (`isolation.network: "none"`);
- pull only when missing by default;
- read-only root filesystem by default;
- all capabilities dropped and no-new-privileges;
- memory and PID limits, with the swap limit pinned to the memory limit so the effective memory ceiling cannot double;
- a CSV-escaped bind-mounted worktree at `/workspace` plus bounded noexec temporary `/tmp` and `/factory-tmp` filesystems sized by `isolation.tmpfsSize` (default `256m`);
- non-root POSIX host user/group mapping (`--user`) so files written to the bind-mounted worktree stay owned by the invoking host user instead of root, with `HOME` pointed at the writable `/factory-tmp` unless the operator explicitly passes `HOME` (podman uses its `keep-id` user namespace because rootless uid remapping would otherwise defeat the ownership preservation). Where there is no unprivileged host identity to preserve — Windows hosts or POSIX processes already running as root — execution is forced to the unprivileged `65534:65534` (nobody) container user rather than defaulting to container root;
- a neutral placeholder file bind-mounted over the worktree `.git` metadata path so PR-controlled code cannot read or mutate host git metadata inside the container;
- filtered environment variables only, with verification-specific additions limited to explicit `verify.passEnv` names.

The writable `/workspace` bind mount exists so dependency installation and build caches work in place, but it means a hostile verification command could otherwise silently mutate the host PR worktree. After every `pr verify`/`pr exec`, the factory compares `git status` snapshots of the host worktree from before and after execution and fails closed with `VERIFICATION_FAILED` if tracked files were modified or new non-ignored files (including symlinks) appeared; gitignored dependency/build output remains invisible to this check by design. A PR worktree containing such residue is never reused: creation refuses dirty existing worktrees and directs the operator to clean and recreate them.

Docker/Podman isolation reduces exposure but is not a perfect sandbox. Container escape, kernel/shared-host exposure, image supply chain, daemon permissions, bind-mount contents, and network policy remain important. Do not mount host credential directories into the image and do not enable bridge networking unless the PR workload truly requires it.

Because the default pull policy fetches mutable tags when the image is missing locally, prefer digest-pinned image references (`image@sha256:…`) in `isolation.image` so the executed artifact cannot change beneath a fixed configuration; update the digest deliberately as part of dependency maintenance.

Custom runners use explicit argv placeholders:

```json
{
  "isolation": {
    "provider": "custom",
    "customRunner": {
      "executable": "company-sandbox",
      "args": ["run", "--worktree", "{worktree}", "--", "{command}"]
    }
  }
}
```

A custom runner's isolation strength is entirely the external system's responsibility. Software Factory validates argv shape, requires each placeholder within a single argument, substitutes placeholders in a single pass (so a worktree path containing the literal text `{command}` cannot inject command text into other arguments), probes executable availability in doctor, filters the process environment, and launches the runner from a neutral filesystem-root working directory rather than the PR worktree. The executable must be absolute or a bare command name resolved through `PATH`; ambiguous relative executable paths are rejected. Missing runner/container executables fail as `ISOLATION_UNAVAILABLE`. Software Factory cannot prove that the runner isolates anything.

`host` mode is an explicit unsafe compatibility setting. It exposes host files, credentials, network, and ambient account authority to PR-controlled code; doctor and session context warn prominently. Because the blast radius is so large, host-mode `pr verify`/`pr exec` additionally requires a valid `untrusted` approval artifact whenever `worktree.prCheckout` is `any-author` and the PR author is not in `worktree.trustedPrAuthors` — even when the checkout itself did not require one. The exec guard also refuses direct `sfactory pr exec` invocations inside host-mode projects and inspects nested `--command` payloads in isolated mode, so the guard cannot be used to launder unreviewed dynamic execution into an unguarded shell.

`worktree.prSetup` remains independent. `never` is an absolute no-execution policy: approval artifacts do not enable setup when it is `never`. If setup is enabled, the same isolated executor is used when PR execution mode is `isolated`.

## Checkout-controlled git hooks

Tracked hook directories are useful for issue workflows but unsafe for PR checkout. If `core.hooksPath` is relative or inside repository-controlled content, PR worktree creation refuses before checkout. Hook paths or individual hook symlinks that resolve into repository-controlled content are also refused; every linked worktree belonging to the repository counts as repository-controlled content. Validation evaluates the effective configuration in the linked-worktree context, covering conditional `includeIf` `gitdir` configuration that would not be visible from the primary checkout. In addition, factory-controlled worktree and PR-checkout git operations force a temporary empty hooks path, so hooks cannot execute midway through creation even when the configured hooks directory is trusted. The same highest-precedence config override channel also neutralizes smudge/clean filter drivers, disables git-lfs smudging through `GIT_LFS_SKIP_SMUDGE`, suppresses recursive submodule fetch, fsmonitor hooks, and the `ext::` transport during those operations, because checkout of unreviewed content must not execute or fetch anything beyond the verified commit objects. Long-running `process` filter commands cannot be emptied the same way — an empty process command is spawned anyway and fails the checkout — so operator-configured process filters such as the git-lfs filter process remain active; they are operator-controlled binaries rather than PR-controlled content. PR checkout itself is staged in a private temporary worktree: only after the staged HEAD matches the approved commit and a fresh server metadata fetch confirms stability is the operator-visible worktree created, directly at the verified immutable commit object, so unapproved or raced content never exists at the final worktree path. A genuine default `.git/hooks` metadata directory and absolute hook paths outside repository-controlled content are permitted; trusted external hooks can still run during later git operations after creation.

This means enabling the optional `.githooks` feature makes PR worktree creation unavailable until the hooks path is moved outside checkout-controlled content or removed. Issue worktrees remain supported because they are built from trusted project state, though hook contents still deserve normal code review.

## Secrets and environment filtering

Do not configure copying of real secret files into worktrees. `copyFiles` is intended for templates such as `.env.example` → `.env.local` where the destination is non-secret local configuration, ignored by git, and not tracked. Copied bytes come only from committed `HEAD` content; dirty or untracked sources are skipped with warnings so uncommitted local secrets/edits are not propagated.

Setup and isolated execution commands do not inherit the full parent environment. Token-like variables, proxy variables, cloud credentials, SSH agent state, and other ambient secrets are omitted unless exact names are explicitly listed in `passEnv`. Doctor reports secret-like environment variable **names** without printing values.

Command failure output is truncated and best-effort redacted for common token forms. Redaction is heuristic and not a substitute for environment filtering or credentialless isolation. Never print secret env vars intentionally.

## Git environment sanitization

Factory git child processes never inherit `GIT_*` environment variables from the parent process. Variables such as `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_CONFIG_PARAMETERS`, count-based `GIT_CONFIG_*` injection, `GIT_SSH_COMMAND`, and `GIT_EXEC_PATH` can redirect repository discovery, inject arbitrary configuration, or execute attacker-chosen commands in every git invocation — and the shell environment of an agent-driven session cannot be trusted to be benign. Sanitization is unconditional rather than configurable because configuration-controlled passthrough would reintroduce the same injection path. The internal hook-isolation override used during PR checkout re-adds its own deliberate `GIT_CONFIG_*` entries on top of the sanitized base; no user-facing passthrough exists.

If your git remotes require a custom SSH command or similar environment-based configuration, move that setting into git configuration instead (for example `core.sshCommand` in `~/.gitconfig` or a conditional include), which is the standard documented location and is not stripped.

The generated **Codex** host hook command resolves the hook entrypoint through shell-level command substitution (`$(git rev-parse …)`) because Codex does not guarantee a project-root working directory or a stable project-directory variable. That expansion runs in the host's shell before factory code executes, so the generated command itself strips repository-directing `GIT_*` variables for the resolution child process (`env -u …` on POSIX, `Remove-Item Env:GIT_*` in the PowerShell variant) before evaluating it. The other five hosts use direct relative invocations and are unaffected, and the linked-mode shim's own internal git resolution (used for primary-checkout fallback) is sanitized as described above.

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
- invoke fallback `npx --yes sfactory@<version>` commands with an exact package version rather than mutable latest resolution;
- run `sfactory sync --check` in CI;
- publish/consume with npm provenance where available.

The repository CI pins GitHub Actions by commit SHA and uses least-privilege token permissions. Publishing uses a split pipeline: dependency installation, build, tests, clean rebuild, packing, artifact inspection, and SBOM generation run without OIDC authority; only the minimal staging job uses the protected environment and `id-token: write`. That job does not check out or execute project source, verifies the exact artifact digest, revalidates live npm registry ordering, attests the artifact, and uses `npm stage publish` rather than direct `npm publish`. A maintainer must still approve the staged package with npm 2FA before it becomes publicly installable, after re-checking that registry state has not moved ahead during the approval window. The npm trusted publisher should be configured with stage-only permission, and package publishing should require interactive 2FA with token publishing disallowed after the bootstrap is complete.

The package has no lifecycle scripts at all, including `prepack`. Because repository `.npmrc` sets `ignore-scripts=true`, a lifecycle-based build hook would not reliably execute during local packing. Release artifact creation therefore performs explicit clean builds rather than relying on lifecycle execution, requires two independent builds to produce the same tarball SHA-256, and uses `npm pack --ignore-scripts`; registry consumers installing the packed tarball never execute package scripts.

## Local configuration override boundary

`.factory/config.local.json` exists for machine preferences, not trust policy. It may override layout, ports, `provider.fetch`, and switch among non-`none` isolation providers already made viable by committed config. It cannot change agent targets, verification commands, worktree trust/setup, lifecycle rules, risk paths, review policy, install mode, or any other security/workflow control; it cannot disable isolation or invent the image/custom runner needed by a provider. Unknown keys and policy keys are rejected, symlinked local-config paths are not followed, and the merged result is revalidated as one configuration.

This boundary is intentional: a machine-local file must not become a stealth way to weaken the repository's reviewed security posture. It is gitignored, so operators should treat its presence as local state and inspect it with `sfactory config show` when behavior differs between machines. Never place secrets in it.

## Escape hatches

`FACTORY_ALLOW_PRIMARY_CHECKOUT=1` disables primary-checkout protections for a process environment. It exists for unusual local recovery situations and should not be set globally. Inline command text such as `FACTORY_ALLOW_PRIMARY_CHECKOUT=1 git ...` is deliberately not honored by the guard because prompt-injected content could otherwise supply its own bypass.

`FACTORY_ALLOW_BASE_PUSH=1` in the optional pre-push hook is a human emergency override. Document when and why it is used in your organization.

`FACTORY_ALLOW_DESTRUCTIVE_LOCAL=1` re-enables forced `git clean` and `git reset --hard` in the guarded shell. Both permanently destroy uncommitted or untracked work, which is why they are blocked by default; set the variable only for a session that intentionally accepts that risk, never globally. Like `FACTORY_ALLOW_PRIMARY_CHECKOUT`, inline command-prefixed assignments are deliberately not honored so prompt-injected content cannot supply its own bypass.

`security.prExecutionMode: "host"`, `security.lifecycleMode: "advisory"`, `security.strictCommandPolicy: false`, and `isolation.network: "bridge"` are explicit risk-acceptance settings. Doctor reports them; none is a safe default.
