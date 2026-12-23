# Manual and core CLI operation

A human can use the worktree engine without any coding-agent host integration.

## Initialize core-only

```bash
sfactory init --yes --agents none --verify-command "make verify"
sfactory labels create   # when GitHub labels are desired
sfactory doctor
```

`--agents none` installs no skills, hooks, or `AGENTS.md` integration. Keep `verifyCommand` non-empty; doctor treats an empty verification gate as not ready.

If you want a human/unsupported agent to read the packaged workflows without host hooks, use `--agents manual` instead. That installs `.agents/skills` but provides no mechanical exec guard.

## Issue lifecycle without agent automation

Create or select an issue, refine it yourself, then use the factory lifecycle commands. Readiness approval is interactive because it represents human intent:

```bash
gh issue create --title "Small task" --label factory:draft --body "Rough idea"
# edit/confirm acceptance criteria, then:
sfactory issue inspect 123
sfactory issue mark-ready 123
```

Use deterministic transitions as work proceeds:

```bash
sfactory issue inspect 123   # check ownership and matching-worktree state first
sfactory issue transition 123 --to factory:in-progress --claim fresh
sfactory issue transition 123 --to factory:in-review
sfactory issue transition 123 --to factory:needs-human   # when blocked
```

Do not mutate lifecycle labels directly with `gh`; direct mutation can bypass coherent lifecycle validation. Moving to `factory:in-progress` requires an explicit claim mode: use `--claim fresh` for unowned new work, `--claim resume` only when continuing the same interrupted run and `issue inspect` reports matching ownership continuity, and `--claim takeover` only for an intentional handoff. Takeover does not discard worktree changes or rewrite the branch. See [workflow.md](workflow.md#issue-ownership-and-explicit-handoff).

Create the isolated worktree:

```bash
sfactory worktree create 123
```

The JSON or human output reports the path, branch, suggested port, next action, and cleanup command. Work inside that sibling directory, run the canonical gate, commit, push, and open a PR using normal project rules:

```bash
sfactory worktree verify 123
```

`worktree verify` is for trusted issue worktrees. It is not safe for PR-controlled code.

## Inspect and repair

```bash
sfactory worktree status 123
sfactory worktree repair 123
sfactory worktree prune --json
```

Use status before cleanup. `repair` fixes stale factory-owned worktree metadata/preparation state; it is not a general repair of user commits.

## Clean up

After merging a factory PR, inspect its read-only cleanup guidance first:

```bash
sfactory pr inspect 456
```

When the merged head branch and commit exactly match a registered issue worktree, the output includes a `worktree clean <issue> --dry-run --delete-branch` preview command and the branch that dry-run reports as `wouldDeleteBranch`. That guidance never performs cleanup. Review it, run the dry-run yourself when desired, and only then choose an actual cleanup command deliberately.

```bash
sfactory worktree clean 123 --if-exists
sfactory worktree clean 123 --delete-branch   # only when branch deletion is intended
```

Use `--force` only after reviewing dirty or untracked worktree content.

## PR inspection/triage

Configure trusted authors and an isolation provider first. Then:

```bash
sfactory pr inspect 456
sfactory pr approve 456          # only when inspect reports required exceptions
sfactory worktree create --pr 456
sfactory pr verify 456
sfactory worktree status 456 --pr
sfactory worktree clean --pr 456 --if-exists
```

Use `sfactory pr exec 456 --command <command>` for targeted dynamic diagnostics through the same isolation policy. Do not open a PR worktree as a new agent project root. Treat files inside it as untrusted data. Approval artifacts are local operator records bound to exact head/base commits, not portable cryptographic proof. `worktree.prSetup: "never"` remains an absolute no-setup policy even after approval.

## Offline or metadata-limited use

Without GitHub metadata, pass an explicit slug and branch prefix:

```bash
sfactory worktree create 123 small-task chore --no-fetch
```

Labels, PR metadata, issue title inference, and the packaged end-to-end workflow require GitHub/`gh`.

## Recovery

If a mutation is interrupted, run `sfactory recover`, inspect the output, then use `sfactory recover --force` only when conservative repair is appropriate. See [troubleshooting.md](troubleshooting.md).
