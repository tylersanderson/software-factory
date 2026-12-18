# Factory workflow

## Label lifecycle

```text
spec:draft → factory:ready → factory:in-progress → factory:in-review → human merge
```

## Specification gate

A normal implementation item must pass through the specification gate:

1. create or select a `spec:draft` issue;
2. invoke `factory-spec` in the configured host;
3. inspect the actual code and resolve ambiguity;
4. show the proposed specification to a human;
5. only after confirmation replace `spec:draft` with `factory:ready`;
6. invoke `factory-run` for that issue.

`factory-run` should refuse issues without the `factory:ready` label, including `spec:draft` or unlabeled issues, and route them back through `factory-spec`. Because GitHub labels do not record which workflow applied them, `factory:ready` is the human-approved lifecycle state; `factory-run` must still validate that the issue body contains a clear goal, testable criteria, scope boundaries, and enough context. This prompt-level precondition is intentionally not a CLI worktree-creation restriction because humans and maintenance workflows can legitimately create local worktrees outside the agent lifecycle.

Manual operators can perform the same lifecycle with `gh` plus the CLI; see [manual-operator.md](manual-operator.md).

`factory:needs-human` is an escalation state for ambiguity, missing authority, design sign-off, or repeated verification failure. `risk:high` marks work touching configured high-risk paths.

Lifecycle labels are deliberately fixed in the initial release. Consistency across projects is more valuable than per-project workflow renaming. Only the high-risk annotation label is configurable so projects can reuse an existing risk label.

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

## PR worktree trust boundary

PR worktrees are more dangerous than issue worktrees because branch content may be attacker-controlled. The default policy only checks out exact trusted author logins. PRs that modify agent/control-plane files fail closed even for trusted authors until a human explicitly approves the exception. Checkout-controlled git hooks also fail closed. PRs are checked out with a detached HEAD rather than a factory-created local branch, so cleanup does not need to delete or reuse contributor branch names.

Agents should use a PR worktree only as a working directory in an already trusted session. They must not open it as a new agent project root, because hooks, rules, instruction files, or skills inside that directory are PR-controlled data rather than authority.

## Branch naming

Issue branches use:

```text
<type>/issue-<number>-<slug>
```

Type inference from issue labels:

- `bug` → `fix`
- `enhancement` → `feat`
- otherwise → `chore`

`software-factory labels create` intentionally bootstraps the `bug`, `enhancement`, and `maintenance` type labels in addition to the factory lifecycle labels because the optional issue templates apply those type labels. `maintenance` remains part of the normal `spec:draft` refinement lifecycle; maintenance branches use the fallback `chore` prefix.

The slug is lowercase alphanumeric plus dashes, limited to 40 characters.

## Verification and repair budget

The `factory-run` workflow must run the configured verification gate plus targeted project checks. It gets a bounded number of repair cycles (default 3). This prevents endless agent loops and creates a clean escalation point.

Verification should fail closed: do not weaken tests, disable lint rules, remove type errors, or bypass hooks merely to make a gate pass.

## Independent review

Before opening a factory PR, implementation work runs the `factory-review` workflow. The review is split into two independent axes:

1. **Standards** — does the diff follow repository rules and conventions?
2. **Spec** — does it satisfy the originating issue and avoid scope creep?

The axes are reported side by side so one cannot wash out the other.

## Human merge boundary

Agents may open and update pull requests, but merging is human-only.

Mechanical protections include:

- blocking `gh pr merge` in configured host exec hook commands;
- blocking direct commits/pushes to the configured base branch;
- blocking force pushes and `--no-verify` bypasses;
- optional `.githooks/pre-push` protection.

These are accident prevention. Use GitHub branch protection and required status checks as authoritative controls.
