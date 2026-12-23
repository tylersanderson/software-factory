# Factory workflow

## Label lifecycle

```text
factory:draft → factory:ready → factory:in-progress → factory:in-review → human merge
```

`factory:needs-human` is an escalation state for ambiguity, missing authority, design sign-off, or repeated verification failure. `risk:high` marks work touching configured high-risk paths.

Lifecycle labels are deliberately fixed in the initial release. Consistency across projects is more valuable than per-project workflow renaming. Only the high-risk annotation label is configurable so projects can reuse an existing risk label.

## Specification and readiness gate

A normal implementation item must pass through the specification gate:

1. create or select a `factory:draft` issue;
2. invoke `factory-spec` in the configured host;
3. inspect the actual code and resolve ambiguity;
4. show the proposed specification to a human;
5. after confirmation, publish the specification;
6. have the human operator run `sfactory issue mark-ready <issue-number>` in an interactive terminal;
7. invoke `factory-run` for that issue only after it is actually `factory:ready`.

Agents never mutate lifecycle labels directly through `gh`, GraphQL, or the REST API. Human readiness approval uses `issue mark-ready`; deterministic non-readiness transitions use:

```bash
sfactory issue transition <issue-number> --to factory:in-progress
sfactory issue transition <issue-number> --to factory:in-review
sfactory issue transition <issue-number> --to factory:needs-human
```

The transition command preserves exactly-one lifecycle state as a coherent operation. It adds the target before removing other lifecycle labels, so a partial failure preferentially leaves visibly invalid multi-label state rather than silently unlabeled work.

Default `security.lifecycleMode: "strict"` mechanically validates issue lifecycle metadata before implementation starts. `factory-run` runs `sfactory issue inspect <issue-number>` and requires:

- exactly one valid lifecycle label;
- state `factory:ready` or `factory:in-progress` for implementation;
- a recorded `factory:ready` labeling event;
- when `security.readyApprovers` is nonempty, the latest ready-label actor matching a complete configured login; comparison is case-insensitive because GitHub account identity is case-insensitive.

The default empty `readyApprovers` means lifecycle state remains strict but actor provenance is optional: any actor who applied the ready label is accepted. Configure complete human logins for stronger enforcement. GitHub label events and local interactive terminal checks are workflow evidence, not cryptographic proof that a human approved immutable specification content; later issue edits or a compromised local agent can still require renewed human review.

`factory-run` must still validate that the issue body contains a clear goal, testable criteria, scope boundaries, and enough context. The lifecycle gate is not a substitute for specification quality. In strict mode, issue-worktree creation also enforces the same implementation eligibility so explicit slug arguments cannot become a lifecycle bypass; advisory mode preserves the raw git-layout primitive for local convenience.

Manual operators can perform the same lifecycle with the CLI; see [manual-operator.md](manual-operator.md).

## Worktree topology

By default the CLI creates sibling worktrees:

```text
repo/
repo-wt-123/       # issue 123
repo-wt-pr-456/    # PR 456
```

The current configuration can customize the parent directory and single-directory name templates through `layout.worktreeParent`, `layout.issueName`, and `layout.prName`.

Benefits:

- parallel agent sessions do not mutate the user's primary checkout;
- node_modules/build outputs are isolated where setup commands are configured;
- each worktree gets a stable suggested port band;
- worktrees can be reused idempotently and cleaned after merge/close.

The primary checkout is for human work and factory orchestration commands, not factory issue implementation.

## PR worktree trust and approval boundary

PR worktrees are more dangerous than issue worktrees because branch content may be attacker-controlled. The default policy only checks out complete trusted author login forms matched case-insensitively. PRs that modify agent/control-plane files fail closed even for trusted authors until a human explicitly approves the exception. Control-plane detection is rename-aware and includes agent instructions/hooks/rules/MCP settings, factory configuration, CI workflow definitions, dependency manifests/lockfiles, and build/container entrypoints because those files can redirect execution. Incomplete changed-file metadata also fails closed.

Exceptions require a local approval artifact:

```bash
sfactory pr inspect <pr-number>
sfactory pr approve <pr-number>
```

The interactive approval binds the repository, PR number, exact head/base commits, and selected exception kinds. Head or base changes invalidate approval. Approval artifacts are local integrity-checked operator records, not portable cryptographic proof; agents never create or modify them. Approval artifacts are the only exception mechanism; there are no command-line bypass flags.

Checkout-controlled git hooks fail closed. PRs are checked out with a detached HEAD rather than a factory-created local branch, so cleanup does not need to delete or reuse contributor branch names. Existing PR worktrees whose head commit no longer matches server metadata fail closed rather than being silently reused.

Agents should use a PR worktree only as a working directory in an already trusted session. They must not open it as a new agent project root, because hooks, rules, instruction files, or skills inside that directory are PR-controlled data rather than authority.

## Isolated dynamic PR execution

Dependency installation, build, test, and verification commands in PR worktrees can execute PR-controlled code. Default `security.prExecutionMode: "isolated"` requires them to run through configured isolation:

```bash
sfactory pr verify <pr-number>
sfactory pr exec <pr-number> --command "npm test"
```

Use `sfactory pr inspect` for static metadata and risk classification before dynamic execution. `isolation.provider: "none"` is fail-closed: dynamic verification is unavailable rather than silently falling back to host execution. Docker/Podman use an explicitly configured trusted image with no network by default; custom runners delegate isolation strength to the external runner. `security.prExecutionMode: "host"` is explicit unsafe compatibility configuration.

Issue worktrees are built from trusted project state and use `sfactory worktree verify <issue-number>` for host-side canonical verification. Do not use that host-side command for PR-controlled code.

## GitHub-hosted CI watch and bounded repair

`sfactory pr watch <pr-number>` is a read-only polling command for GitHub Actions status at the exact current PR head SHA. It is intentionally distinct from `sfactory pr verify`: watch observes GitHub-hosted checks, while verify executes the project's verification command locally through the untrusted-PR isolation/approval model.

After a human merge, `sfactory pr inspect <pr-number>` is the read-only cleanup inspection point. When the merged PR head branch names a factory issue and a registered issue worktree is still at exactly that branch and commit, it reports dry-run-only `worktree clean` guidance plus the `wouldDeleteBranch` preview. If `pr watch` is run after the PR has already merged, successful output includes the same guidance. Agents and automation must not execute the command as a side effect; the operator decides whether to preview and clean. No `factory:merged` lifecycle label exists.

The `factory-ci-repair` prompt workflow uses that watch output as machine evidence for a conservative repair loop. In the MVP it fails closed unless the PR head branch exactly matches one local factory issue worktree and the associated issue has coherent lifecycle metadata with recorded ready provenance. It never repairs arbitrary external PRs, never merges, never reruns workflows, and never pushes to the base branch. Repair is bounded by the configured `maxRepairCycles`; exhaustion or non-actionable infrastructure/permission/cancellation/indeterminate failures escalate through `sfactory issue transition <issue-number> --to factory:needs-human`.

## Branch naming

Issue branches use:

```text
<type>/issue-<number>-<slug>
```

Type inference from issue labels:

- `bug` → `fix`
- `enhancement` → `feat`
- otherwise → `chore`

`sfactory labels create` intentionally bootstraps the `bug`, `enhancement`, and `maintenance` type labels in addition to the factory lifecycle labels because the optional issue templates apply those type labels. `maintenance` remains part of the normal `factory:draft` refinement lifecycle; maintenance branches use the fallback `chore` prefix.

The slug is lowercase alphanumeric plus dashes, limited to 40 characters.

## Verification and repair budget

The `factory-run` workflow must run the configured verification gate plus targeted project checks. It gets a bounded number of repair cycles (default 3). This prevents endless agent loops and creates a clean escalation point.

Verification should fail closed: do not weaken tests, disable lint rules, remove type errors, or bypass hooks merely to make a gate pass.

## Independent review

Before opening a factory PR, implementation work runs the `factory-review` workflow. The review is split into two independent axes:

1. **Standards** — does the diff follow repository rules and conventions?
2. **Spec** — does it satisfy the originating issue and avoid scope creep?

The axes are reported side by side so one cannot wash out the other. For PR triage, dynamic execution evidence is meaningful only when it came through the factory isolated PR verification path.

## Human merge boundary

Agents may open and update pull requests, but merging is human-only.

Mechanical protections include:

- blocking `gh pr merge` in configured host exec hook commands;
- blocking direct commits/pushes to the configured base branch;
- blocking force pushes and `--no-verify` bypasses;
- blocking lifecycle-label mutation and recognized GitHub mutation API use when strict command policy is enabled;
- optional `.githooks/pre-push` protection.

These are accident prevention. Use GitHub branch protection and required status checks as authoritative controls.
