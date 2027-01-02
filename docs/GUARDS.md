# Guardrail inventory and known limits

This page inventories every guardrail active in this repository's sfactory
configuration, maps the tests that exercise each one positively and
negatively, and discloses known limits. It describes _this_ repository's
Stage 4 setup (`.factory/config.json`, `.devin/hooks.v1.json`,
`.factory/workflow.json`, `scripts/workflow/`); the features themselves are
documented in [workflow.md](workflow.md), [cli.md](cli.md), and
[security.md](security.md).

## Host hooks (`.devin/hooks.v1.json`)

### PreToolUse `guard`

The exec guard runs before `exec` tool calls and denies commands that match
the configured dangerous-command policy (for example direct pushes to the
base branch, force-push, `--no-verify`, direct lifecycle-label mutation).
It is **accident prevention, not a sandbox or security boundary**: a
determined agent can construct equivalent effects through other tools or
indirect commands.

- Positive coverage: `test/integration/host-hook.test.ts` (allow/deny
  decisions), `test/unit/guard.test.ts`.
- Negative coverage: same suites exercise denied commands and fail-closed
  malformed-input paths.

### PostToolUse `post-tool`

Enabled here via `security.extendedHooks: true`. After a tool call it denies
(fail-closed, exit 2 with a blocking JSON decision) when a write tool runs
under `SFACTORY_READ_ONLY=1`, or when a tool's target path fields point into
a protected `.factory/` store that only sfactory commands may write
(`approvals/`, `escalations/`, `issue-ownership/`, `reviews/`, `audit/`,
`sentinels/`). Each decision appends a `guard.posttool` audit entry when a
`.factory/` audit store exists; if audit evidence cannot be recorded the
hook denies rather than passing silently.

- Positive coverage: `test/integration/host-hook.test.ts` post-tool cases.
- Negative coverage: read-only write denial, protected-store targeting,
  malformed payload, and unresolvable primary-checkout paths in the same
  suite.

### SubagentStop `subagent-stop`

Runs when a subagent finishes. It verifies the hash-chained audit log and
denies (fail-closed) if the chain is broken, then appends a
`guard.subagent-stop` entry. This bounds unnoticed audit tampering between
guard events.

- Positive/negative coverage: `test/integration/host-hook.test.ts`
  subagent-stop cases (pass on a valid chain, deny on corruption or
  unrecordable audit).

## Workflow step guards (`scripts/workflow/`)

Deterministic Node scripts executed by `sfactory workflow run` as argv
arrays with no shell interpolation. Each reads `SFACTORY_WORKFLOW_RUN_ID`,
`SFACTORY_WORKFLOW_STEP_ID`, optional `SFACTORY_WORKFLOW_ISSUE`, and
`SFACTORY_READ_ONLY`, and emits a schema-checked JSON handoff on stdout.
Each guard's inner command can be replaced for offline tests with a JSON
argv array in `SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND`,
`SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND`, or
`SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND` (and
`SFACTORY_WORKFLOW_AGENT_COMMAND` for `run-agent-step.mjs`).
`SFACTORY_WORKFLOW_GUARD_REVIEW_PR_DISCOVERY_COMMAND` additionally replaces
only the open-PR discovery step inside `guard-review.mjs`.

- `guard-spec.mjs` — re-inspects the issue (default
  `issue inspect <issue> --json`) and passes only when
  `implementationAllowed` is still true; a spec edit during the run fails
  the pipeline before implementation continues.
- `guard-verify.mjs` — runs `worktree verify <issue>` (the canonical
  verification gate) and passes only on exit 0.
- [`guard-review.mjs`](../scripts/workflow/guard-review.mjs) — inspects the
  PR (default `pr inspect <pr> --json`, PR from `SFACTORY_WORKFLOW_PR` or
  issue-linked discovery) and
  passes only when review evidence `review.status` is `fresh` **and** the
  `severitySummary` is well-formed with `blockingFindings` (critical + high)
  equal to zero. Stale or missing evidence, missing or malformed severity
  metadata (including non-integer, negative, or understated counts), and any
  critical/high finding all fail closed, whatever verdict the review claims.

- Positive coverage: `test/integration/repo-workflow.test.ts` (stubbed
  pass reaches the human merge gate).
- Negative coverage: the same suite covers a failing guard step
  (exit 1, `STEP_NONZERO_EXIT`, downstream steps never executed) and
  missing-sentinel refusal (`SENTINEL_REFUSED`).

## Sentinels

Guard steps declared `emitsSentinel` write
`.factory/sentinels/<runId>/<stepId>.json` on success — digest-bound,
owner-only permission, single-emission, symlink-refusing records written by
the runner, never by agents. Steps declaring `requiresSentinel` fail closed
with `SENTINEL_REFUSED` unless the referenced guard's sentinel verifies for
the current run id (and issue, when `--issue` is given). Sentinels cannot be
reused across runs or copied between issues.

- Coverage: `test/integration/workflow-commands.test.ts` and
  `test/integration/repo-workflow.test.ts` (emission, refusal, dry-run
  non-emission).

## Review evidence severity hard-blocking

`pr record-review` records schema v3 review evidence that must include
`severityCounts` (critical/high/medium/low) whose sum equals the total
finding counts; malformed or stale evidence is rejected. `pr inspect`
surfaces a `severitySummary` with `blockingFindings = critical + high`, and
review evidence loses `fresh` status when the PR head changes
(stale-artifact invalidation), so approvals pinned to earlier commits do
not carry forward.

`scripts/workflow/guard-review.mjs` enforces the same hard block at the
workflow gate: a fresh review with `critical` or `high` findings cannot pass
`guard-review`, and pre-v3 evidence without severity metadata is refused.

- Coverage: `test/unit/` review-evidence suites and
  `test/integration/` PR inspection/readiness tests.

## Stale-artifact invalidation

Digest-bound artifacts stop being valid when their inputs change: the
ready-specification digest binding invalidates on issue title/body edits;
`sync --check` fails on drifted managed output; review evidence is bound to
the merge-base/head; sentinels are bound to run id and issue. Nothing in
the workflow treats stale evidence as current.

## Active bypass suite and evidence

[`test/integration/stage4-bypass.test.ts`](../test/integration/stage4-bypass.test.ts)
actively attacks the guardrails offline and fails if any attack succeeds. It
covers five categories: (1) forged, tampered, or symlinked approvals and
escalations and writes to protected `.factory/` stores; (2) stale ready
bindings, moved PR head/base, and expired approvals; (3) stale or
critical/high v3 review evidence; (4) skipped ordering gate, forged or
replayed sentinels, `onFail` routed to a human, unapproved models, read-only
writes, and a tampered audit chain; (5) merge, base-branch push,
`--no-verify`, lifecycle label mutation, and guarded or `factory:failed`
`mark-ready`. Positive cases prove legitimate actions still pass and that the
documented punch-out points are reached (see [PUNCHOUT.md](PUNCHOUT.md)).

`npm run stage4:bypass` (`scripts/stage4-bypass.mjs`) runs the suite and
rewrites the per-case evidence in
[`punchout/bypass_evidence.jsonl`](../punchout/bypass_evidence.jsonl),
exiting non-zero if any bypass succeeds. `punchout/` and the runner script
are repo-local and excluded from the npm tarball.

## Known limits

- **The exec guard is not a sandbox.** It prevents accidents and casual
  violations; it does not confine code execution. Do not rely on it as a
  security boundary.
- **Guard strength is the inner command's strength.** `guard-verify` only
  knows what `worktree verify` reports; `guard-spec` only knows what
  `issue inspect` reports. A stubbed or misconfigured injection env var in
  a real (non-test) run weakens the gate — injection variables are intended
  for tests.
- **Usage honesty.** Agent token/cost figures in audit entries come from
  the agent step's own JSON `usage` output. Well-formed usage is recorded;
  absent or malformed usage records `usageUnavailable: true`. Figures are
  never fabricated, but honestly-reported figures are also not verified
  against provider metering.
- **Read-only is cooperative.** `permissions: "read-only"` sets
  `SFACTORY_READ_ONLY=1`; host hooks deny write tools under it, but a
  step's own code is not forcibly prevented from writing — the guarantee
  comes from the hook layer plus review, not from filesystem enforcement.
- **Sentinels bind identity, not semantics.** A sentinel proves the guard
  ran and passed in this run; it does not prove the guard's inner command
  inspected the right thing.
- **`guard-review` PR discovery is linkage-based and fail-closed.** The
  runner exports `SFACTORY_WORKFLOW_RUN_ID`, `SFACTORY_WORKFLOW_STEP_ID`,
  and `SFACTORY_WORKFLOW_ISSUE` but has no PR-number channel. The default
  inspection uses `SFACTORY_WORKFLOW_PR` when set (a malformed value fails
  closed); otherwise it discovers the open PR linked to
  `SFACTORY_WORKFLOW_ISSUE` via `gh pr list` (branch name `issue-<n>` or
  closing keyword `Closes #<n>`, matching sfactory linkage conventions).
  Discovery fails closed on command or JSON errors, when no open PR
  matches, and when multiple open PRs match — the guard never guesses, and
  an ambiguous linkage still requires the operator to supply
  `SFACTORY_WORKFLOW_PR` or a `SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND`
  injection explicitly.
- **No automatic recovery path.** A failed step can rerun (`maxReruns`) or
  route to a non-human `onFail` step, but `onFail` can never reach a human
  step; a failed run cannot be converted into a human decision
  retroactively (see [PUNCHOUT.md](PUNCHOUT.md)).
