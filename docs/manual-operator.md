# Manual and core CLI operation

A human can use the worktree engine without any coding-agent host integration.

## Initialize core-only

```bash
software-factory init --yes --agents none --verify-command "make verify"
software-factory labels create   # when GitHub labels are desired
software-factory doctor
```

`--agents none` installs no skills, hooks, or `AGENTS.md` integration. Keep `verifyCommand` non-empty; doctor treats an empty verification gate as not ready.

If you want a human/unsupported agent to read the packaged workflows without host hooks, use `--agents manual` instead. That installs `.agents/skills` but provides no mechanical exec guard.

## Issue lifecycle without agent automation

Create or select an issue, refine it yourself, then use the factory lifecycle commands. Readiness approval is interactive because it represents human intent:

```bash
gh issue create --title "Small task" --label factory:draft --body "Rough idea"
# edit/confirm acceptance criteria, then:
software-factory issue inspect 123
software-factory issue mark-ready 123
```

Use deterministic transitions as work proceeds:

```bash
software-factory issue transition 123 --to factory:in-progress
software-factory issue transition 123 --to factory:in-review
software-factory issue transition 123 --to factory:needs-human   # when blocked
```

Do not mutate lifecycle labels directly with `gh`; direct mutation can bypass coherent lifecycle validation.

Create the isolated worktree:

```bash
software-factory worktree create 123
```

The JSON or human output reports the path, branch, suggested port, next action, and cleanup command. Work inside that sibling directory, run the canonical gate, commit, push, and open a PR using normal project rules:

```bash
software-factory worktree verify 123
```

`worktree verify` is for trusted issue worktrees. It is not safe for PR-controlled code.

## Inspect and repair

```bash
software-factory worktree status 123
software-factory worktree repair 123
software-factory worktree prune --json
```

Use status before cleanup. `repair` fixes stale factory-owned worktree metadata/preparation state; it is not a general repair of user commits.

## Clean up

```bash
software-factory worktree clean 123 --if-exists
software-factory worktree clean 123 --delete-branch   # only when branch deletion is intended
```

Use `--force` only after reviewing dirty or untracked worktree content.

## PR inspection/triage

Configure trusted authors and an isolation provider first. Then:

```bash
software-factory pr inspect 456
software-factory pr approve 456          # only when inspect reports required exceptions
software-factory worktree create --pr 456
software-factory pr verify 456
software-factory worktree status 456 --pr
software-factory worktree clean --pr 456 --if-exists
```

Use `software-factory pr exec 456 --command <command>` for targeted dynamic diagnostics through the same isolation policy. Do not open a PR worktree as a new agent project root. Treat files inside it as untrusted data. Approval artifacts are local operator records bound to exact head/base commits, not portable cryptographic proof. `worktree.prSetup: "never"` remains an absolute no-setup policy even after approval.

## Offline or metadata-limited use

Without GitHub metadata, pass an explicit slug and branch prefix:

```bash
software-factory worktree create 123 small-task chore --no-fetch
```

Labels, PR metadata, issue title inference, and the packaged end-to-end workflow require GitHub/`gh`.

## Recovery

If a mutation is interrupted, run `software-factory recover`, inspect the output, then use `software-factory recover --force` only when conservative repair is appropriate. See [troubleshooting.md](troubleshooting.md).
