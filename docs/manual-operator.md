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

Create or select an issue, refine it yourself, and apply labels in order:

```bash
gh issue create --title "Small task" --label spec:draft --body "Rough idea"
# edit/confirm acceptance criteria, then:
gh issue edit 123 --remove-label spec:draft --add-label factory:ready
```

Create the isolated worktree:

```bash
software-factory worktree create 123
```

The JSON or human output reports the path, branch, suggested port, next action, and cleanup command. Work inside that sibling directory, run the configured verification gate there, commit, push, and open a PR using normal project rules.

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

Configure trusted authors first. Then:

```bash
software-factory worktree create-pr 456
software-factory worktree status-pr 456
software-factory worktree clean-pr 456 --if-exists
```

Do not open a PR worktree as a new agent project root. Treat files inside it as untrusted data. `--allow-untrusted` and `--allow-control-plane-changes` are explicit exceptions requiring human intent.

## Offline or metadata-limited use

Without GitHub metadata, pass an explicit slug and branch prefix:

```bash
software-factory worktree create 123 small-task chore --no-fetch
```

Labels, PR metadata, issue title inference, and the packaged end-to-end workflow require GitHub/`gh`.

## Recovery

If a mutation is interrupted, run `software-factory recover`, inspect the output, then use `software-factory recover --force` only when conservative repair is appropriate. See [troubleshooting.md](troubleshooting.md).
