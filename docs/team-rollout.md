# Team rollout guide

This guide is for maintainers rolling Software Factory out to a team rather than validating a single local proof of concept. The central rule is that trust, workflow, and verification policy are repository decisions: commit them deliberately, review changes to them, and keep machine preferences out of policy.

## 1. Establish the operating model first

Agree on these points before generating configuration:

- which agent hosts are supported by the team;
- whether Node-linked installs or vendored installs are the default for each repository;
- who is allowed to mark issues ready;
- which bot authors, if any, are trusted for PR checkout;
- what isolation image or runner is trusted for dynamic PR verification;
- which external branch protections and CI checks remain mandatory.

Software Factory is a control layer, not a replacement for GitHub branch protection, CODEOWNERS review, external CI, or audit-grade approval evidence.

## 2. Standardize lifecycle labels

Create labels once per repository and then inspect drift:

```bash
sfactory labels create --dry-run
sfactory labels create
sfactory labels check
```

Factory lifecycle labels and the configured risk label are exact-managed: color and description are part of the workflow contract. The stock type labels `bug`, `enhancement`, and `maintenance` are existence-only by default because teams often customize them. Use `--include-type-labels` when the team intentionally wants factory stock color/description synchronization for those labels as well:

```bash
sfactory labels check --include-type-labels
sfactory labels sync --dry-run --include-type-labels
```

Do not mutate lifecycle labels directly with `gh` in normal operation. Use `issue mark-ready` for human readiness approval and `issue transition` for deterministic workflow movement.

Teams should also agree on the ownership handoff playbook before running parallel implementation sessions:

- implementation ownership is shared through marked GitHub issue comments, so it is visible across machines to anyone who can read the issue; it does not use or overwrite assignees;
- the authenticated account needs permission to read issue metadata/events/comments for inspection and to create comments for `fresh`/`takeover` claims;
- `.factory/issue-ownership/` is gitignored local continuity state, not a team secret, approval record, host-process identity, or portable proof. Two simultaneous agents sharing the same GitHub account and checkout can both match it, so stronger separation requires coordination or separate checkouts/accounts;
- interrupted work is resumed only when continuing the same run and `sfactory issue inspect` reports matching continuity; a different or unavailable owner requires an explicit `--claim takeover` decision;
- takeover preserves dirty worktrees and branch history. Discarding work remains a separate human decision;
- ownership is cooperative duplicate-work avoidance, not a distributed lease, GitHub authorization rule, or repository-wide mutual-exclusion lock. Comment races and visibility failures are possible and must be handled through inspection rather than assumptions.

## 3. Commit a minimal policy, then expand

Start with a small reviewed `.factory/config.json`:

- explicit canonical `verifyCommand`;
- supported `agents.targets`;
- strict lifecycle defaults;
- `prSetup: "never"` and isolated PR execution defaults;
- trusted author list limited to complete login forms the team actually reviewed;
- risk paths and project docs that help agents focus verification.

Avoid copying a maximal example into every repository. Configured setup commands, network access, trusted authors, and pass-through environment variables all expand execution or trust surface.

Use `security.readyApprovers` when the team needs approval-author provenance for readiness. An empty list means readiness still requires a valid labeling event and digest binding but does not restrict the binding author beyond repository permissions.

## 4. Choose linked or vendored mode deliberately

Node repositories that depend on `sfactory` usually benefit from `installMode: "linked"`: hook implementation, skills, schemas, and operating-contract rendering resolve from the installed package and therefore update through `npm install`. This is especially useful in teams with many Node repositories, but it requires dependency installation before hooks can run.

Non-Node or fully self-contained repositories usually use vendored mode. Vendored files update through explicit `sfactory sync`, making upgrades visible as reviewed repository diffs.

When switching modes, run sync and then fix the project-owned schema reference only if prompted:

```bash
sfactory sync
sfactory doctor
sfactory sync --fix-schema   # only when doctor reports a schema-reference mode mismatch
```

## 5. Separate machine preferences from repository policy

`.factory/config.local.json` is gitignored and intended for individual machine differences:

- worktree parent/naming layout;
- deterministic port assignment;
- whether issue-worktree creation fetches by default;
- selection among already viable non-`none` isolation providers.

It cannot weaken security or workflow policy. Teams should treat unexpected policy differences as a sign of config drift, not something to solve by adding policy keys to local config. Use `sfactory config show` during support triage to see effective values and provenance.

## 6. Require external controls

Factory controls are deliberately local and deterministic. Teams should still configure:

- protected base branches with no direct pushes;
- required external CI checks;
- required human review/CODEOWNERS where appropriate;
- GitHub rules preventing agents or automation tokens from merging;
- least-privilege tokens and separate bot identities;
- audit logging or review evidence outside local approval artifacts.

`doctor` reports missing external merge enforcement or CI as informational because it cannot prove organization policy locally. That does not make those controls optional.

## 7. Make doctor output actionable

Run doctor in automation and onboarding:

```bash
sfactory doctor
sfactory doctor --json
```

The report distinguishes operator-actionable warnings and failures from informational boundary notes. A clean install should generally have zero warnings and zero failures even though informational checks still document external controls or optional posture.

Doctor also checks approval-artifact hygiene. Expired artifacts are not evidence of current approval; clean them deliberately:

```bash
sfactory pr approvals prune --dry-run
sfactory pr approvals prune
```

Malformed artifacts are preserved unless `--include-malformed` is explicit so operators can investigate tampering or corruption.

## 8. Prepare maintainers for PR exceptions

Teams need a shared playbook for control-plane and untrusted-author exceptions:

1. read `sfactory pr inspect <pr>` and group hits by CI/agent control, build/dependency control, and repository configuration;
2. inspect the actual diff at the exact head/base revisions;
3. decide whether the revision is acceptable before approving;
4. run `sfactory pr request-approval <pr>` and then interactive `sfactory pr approve <pr>` personally;
5. use isolated `pr verify`/`pr exec` for dynamic evidence;
6. use read-only `pr merge-readiness` as a consolidated cross-check, not as a merge decision;
7. re-review after force pushes because approvals bind exact commits and expire after seven days.

Approval artifacts are local operator records, not portable cryptographic proof. Do not copy them between machines and do not treat them as a substitute for external review.

## 9. Automate safely with JSON contracts

Most operational commands support `--json`. Successful payloads use `schemaVersion: 1` and stable `sfactory.*` type discriminators. Fatal errors in JSON mode go to stderr as `sfactory.error` envelopes, keeping stdout free of partial success data.

Use this for dashboards or scheduled hygiene checks, but do not automate human trust decisions merely because JSON is available. In particular, `pr merge-readiness` status `ready` means only that no factory-visible blocker was found; it is not merge approval. `issue mark-ready` and `pr approve` intentionally remain interactive.

## 10. Roll out in phases

Recommended rollout order:

1. one pilot repository with a small active maintainer group;
2. core lifecycle labels, strict config, external branch protection, and canonical verification;
3. one or two low-risk documentation/test issues end to end;
4. onboarding material linking [first-pr-walkthrough.md](first-pr-walkthrough.md);
5. trusted bot authors and isolated dynamic PR verification after the isolation image is reviewed;
6. broader repository rollout with upgrade and support ownership documented.

For each repository, run `sfactory doctor`, inspect generated diffs, and validate one upgrade path before declaring adoption complete. Keep a team-internal note of deviations, but prefer upstream documentation or reviewed config changes over undocumented local practice.
