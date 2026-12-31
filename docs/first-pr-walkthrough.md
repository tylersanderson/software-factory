# First PR walkthrough

This walkthrough takes one small issue from intake to a human-reviewed PR using the factory workflow. It assumes Software Factory is installed and synced in the repository and that `sfactory doctor` reports no failures.

Use a small, reversible first issue. The goal is to learn the control points before using the workflow on risky work.

## 0. Pilot the workflow-specific preflights

Before choosing the pilot issue, ask doctor whether this checkout is ready for issue implementation:

```bash
sfactory doctor --workflow issue
```

A ready result means the repository-level prerequisites for one issue workflow are present. It does not approve or inspect any particular issue; that happens later with `sfactory issue inspect <issue>`. If the result is blocked, follow the remediation printed for each blocker instead of weakening a default. In particular, `isolation.provider: "none"` is not an issue-workflow blocker because implementation and `worktree verify` do not require PR isolation.

Separately, decide whether this repository is ready for isolated PR triage:

```bash
sfactory doctor --workflow pr-triage
```

A blocked result is actionable, not a prompt to switch to host execution. For example, when `isolation.provider` is `none`, either skip PR-triage piloting for this checkout or deliberately configure a reviewed Docker/Podman image (preferably digest-pinned or otherwise controlled) or a vetted custom runner as described in [configuration.md](configuration.md#isolationprovider-and-isolationimage), install/start that provider, and rerun the same preflight. If the image is absent but `isolation.pull` is `missing`, treat the report as permission for a later pull only — not as evidence that the pull or verification will succeed. Custom-runner availability likewise is not proof of isolation strength.

PR-triage readiness is also only repository-level. A specific PR can still require human review or a local approval artifact; use `sfactory pr inspect <pr>` before checkout. Both doctor preflights are bounded diagnostics: they do not pull images, start containers, create worktrees, mutate GitHub state, change configuration, or run project/PR verification.

## 1. Create a draft issue

Create the issue as a draft. Keep the requested change narrow enough that the specification can be verified mechanically.

```bash
gh issue create \
  --title "Add a bounded example task" \
  --label factory:draft \
  --body "Describe the desired behavior, constraints, and acceptance evidence."
```

Do not add `factory:ready` directly with `gh`. Readiness is a human approval event and must go through the factory command so the lifecycle can verify it later.

## 2. Refine the specification

In the trusted primary checkout, ask the agent to run the `/factory-spec` workflow for the issue. The specification pass should turn vague intent into:

- concrete scope and non-goals;
- files or subsystems expected to change, optionally with bounded `factory-retrieval-hints` affected/test paths treated as untrusted retrieval cues;
- verification expectations;
- a concise body within the specification budget (under 12,000 characters and at most 7 acceptance criteria, split larger work);
- risk-relevant details such as dependency, CI, agent-configuration, or generated-file changes.

Inspect the resulting issue text. If it is underspecified, keep it in `factory:draft` and refine it again. The factory intentionally refuses implementation for draft issues.

## 3. Approve readiness as a human

Run the interactive operator command yourself:

```bash
sfactory issue mark-ready <issue>
```

This is deliberately interactive. An agent must not self-approve readiness or write the readiness binding. The command records a server-visible digest of the exact issue title/body; later title/body edits fail closed until you review and run it again, while ordinary comments do not invalidate approval. In repositories that configure `security.readyApprovers`, the GitHub actor applying the ready label and writing the binding must also be in that allowlist.

## 4. Claim the issue and create the isolated worktree

In strict lifecycle mode an issue worktree can only be created after the issue has been claimed. `/factory-run` (step 5) performs inspection, the claim, and worktree creation or reuse for you, so you normally do not run these commands by hand. To do it manually, use the exact invocation shown by the project operating contract (`sfactory context`, or `.factory/context.md` in vendored mode). Typically:

```bash
sfactory issue inspect <issue>
sfactory issue transition <issue> --to factory:in-progress --claim fresh
sfactory worktree create <issue>
```

Use `--claim fresh` only for an unowned `factory:ready` issue. Use `--claim resume` only to continue your own interrupted run when `issue inspect` reports matching ownership continuity, and `--claim takeover` only for an explicit handoff. Never change lifecycle labels directly with `gh`, and do not run `worktree create` before the claim: it refuses with `ISSUE_OWNERSHIP_REFUSED` for an unowned issue.

The worktree command creates a branch and sibling worktree for the issue, applies configured non-secret template copies, and runs explicitly configured setup commands. Record the printed path. Do not turn an existing random checkout into the factory worktree; let the CLI construct it so metadata and ownership are consistent.

For machines without network access, `--no-fetch` is available only when the stale-base risk is understood. Teams can also disable fetches per machine through `.factory/config.local.json` without weakening repository policy.

## 5. Implement with `/factory-run`

Open or attach the agent session according to the project host instructions, then run `/factory-run <issue>` from the trusted workflow context. It inspects ownership, claims the issue, and creates or reuses the worktree before the implementation loop, which should:

1. read the approved issue specification and project instructions;
2. make the smallest coherent change;
3. run focused checks;
4. run the canonical verification gate before review.

The canonical gate is the repository's configured `verifyCommand`. It may have its own `verify.timeoutSeconds` and explicit `verify.passEnv` additions. Environment variables are denylisted by default; do not add secret-like names merely to make a poorly isolated test pass.

## 6. Run independent review

Before opening the PR, run the independent `/factory-review` workflow. Review must evaluate the diff against the issue specification rather than simply repeating implementation reasoning.

If review finds a defect, return to implementation in the same worktree. The configured repair cycle limit bounds repeated loops; use `factory:failed` when the repair loop is exhausted, or `factory:needs-human` when a human decision is required, rather than hiding uncertainty.

## 7. Open and triage the PR

The agent may open or update the PR as part of the factory workflow, but it must never merge it. Humans remain responsible for final review, external branch protection, CI requirements, and merge.

Inspect machine-oriented PR state when needed:

```bash
sfactory pr inspect <pr>
```

`pr inspect` separates trust, approval, control-plane, and verification concerns. Control-plane hits are grouped into CI/agent-control surfaces, build/dependency-control surfaces, and repository configuration so the operator can focus review. If approval is missing, the output includes the next remediation command.

## 8. Handle exceptions deliberately

Most first-pass PRs should not need approval exceptions. Exceptions exist for two distinct cases:

- the author is outside `worktree.trustedPrAuthors`;
- the diff touches control-plane surfaces such as hooks, agent instructions, CI, dependency/build control, or factory configuration.

When an exception is intentional, inspect the exact head/base commits and approve locally:

```bash
sfactory pr inspect <pr>
sfactory pr request-approval <pr>
sfactory pr approve <pr>
```

Approvals expire after seven days and bind exact revisions. A force-push or retarget invalidates them. Expired artifacts can be previewed and removed with:

```bash
sfactory pr approvals prune --dry-run
sfactory pr approvals prune
```

Approval never permits dependency installation when `worktree.prSetup` is `never`, and it never authorizes merge. Host execution of untrusted PR content remains an explicit unsafe compatibility mode.

## 9. Verify PR-controlled changes safely

Dynamic dependency, build, test, or verification commands in a PR worktree must use the factory execution boundary:

```bash
sfactory pr verify <pr>
sfactory pr exec <pr> --command "<bounded command>"
```

With the default `security.prExecutionMode: "isolated"`, these commands require a configured Docker, Podman, or custom isolation provider. Configure a trusted image deliberately in committed config. A machine may choose between already viable non-`none` providers in `.factory/config.local.json`, but it cannot switch isolation off or invent missing provider settings.

## 10. Merge as a human and clean up

After external review and required CI pass, a human merges the PR through normal GitHub controls. Inspect the merged PR for read-only cleanup guidance:

```bash
sfactory pr inspect <pr>
```

When the exact merged head branch and commit match the registered issue worktree, the output prints an operator-run `worktree clean <issue> --dry-run --delete-branch` preview and its `wouldDeleteBranch` result. Then clean the issue or PR worktree intentionally:

```bash
sfactory worktree clean <issue>
```

Preview cleanup first when desired:

```bash
sfactory worktree clean <issue> --dry-run
```

The dry run reports planned actions without deleting files or branches. Use `--force` only after inspecting uncommitted or unexpected state.

## What good completion looks like

A successful first PR demonstrates all of these controls:

- exactly one valid lifecycle label at each step;
- readiness approved by a human through the factory command;
- work performed in a factory-created worktree;
- canonical verification and independent review completed;
- no direct base-branch commit, push, or merge by the agent;
- no hand-edited approval artifacts or lifecycle labels;
- no weakening of isolation or verification merely to obtain a pass.

After that, scale to larger issues gradually and tune committed configuration through reviewed PRs rather than local ad hoc edits.
