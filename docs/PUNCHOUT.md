# Human punch-out points and failure separation

sfactory is a human-in-the-loop harness: agents prepare work, humans decide.
This page lists every point where control returns to a human operator and
explains why workflow _failures_ are deliberately separated from human
_decisions_.

## Punch-out inventory

### `factory:needs-human` (issue lifecycle)

Any agent may transition an issue to `factory:needs-human` via
`issue transition <n> --to factory:needs-human` when a human decision is
required — a blocked ownership handoff, an ambiguous specification, or a
policy question. It is **not** used for ordinary workflow failure; that is
what `factory:failed` is for. A `factory:needs-human` issue re-enters the
lifecycle only through `factory:draft` after a human resolves the question.

### `issue mark-ready` (readiness approval)

The transition `factory:draft` → `factory:ready` happens only through the
interactive `node dist/cli.js issue mark-ready <n>`, which records a
sha256 digest binding of the issue title/body. Only a configured
`readyApprovers` actor can bind the specification. Any later title/body
edit invalidates the binding and blocks implementation until a human
re-runs `mark-ready`. Agents must never create or mutate ready-binding
comments through `gh` or the API.

### `pr request-approval` → `pr approve` (PR exceptions)

PR exceptions (untrusted or control-plane changes that need a human sign-off
before merge eligibility) follow a strict ordering: `pr request-approval`
writes an escalation record under `.factory/escalations/`, then the
interactive `pr approve` writes a local approval artifact under
`.factory/approvals/`. Both directories are human-only stores; agents must
never create, edit, copy, or delete their contents, and no agent command can
short-circuit the ordering.

### `human-merge-gate` / human-only merge

The terminal step of `.factory/workflow.json` is a `human` step
(`human-merge-gate`). When the runner reaches it, the run stops with
`punch_to_human` and the merge decision is entirely the operator's: agents
never merge PRs, never run `gh pr merge`, and never commit to the base
branch. The `factory:in-review` lifecycle state likewise ends only in a
human merge (or a human-driven return to `factory:draft`). Reaching the
gate also presumes `guard-review` passed, which requires the operator to
supply the PR number via `SFACTORY_WORKFLOW_PR` — the runner has no PR
channel — or an equivalent guard command override (see
[GUARDS.md](GUARDS.md) known limits).

## Why `fail_workflow` cannot route to a human

The workflow schema forbids `onFail` transitions that target a `human`
step, and the validator rejects such documents outright. This is
intentional:

- **Failure is not a decision.** A failing step means the pipeline's
  evidence is incomplete or wrong — the correct response is diagnosis and
  repair (bounded reruns via `maxReruns`, or `factory:failed` and a return
  to `factory:draft`), not a human approval that would launder a failed
  gate into an endorsed outcome.
- **Approval ambiguity.** If a failure could punch out, a human reading
  "workflow stopped" could not distinguish "everything passed; decide
  whether to merge" from "something failed; decide whether to ignore it."
  Exit 2 is reserved exclusively for the former.
- **Tamper resistance.** A step that can influence its own failure path
  could route itself to a human rubber stamp; the schema removes that
  option.

The runner itself never mutates issue labels; after a run exits 1 the
operator or agent follows the lifecycle — `issue transition <n> --to
factory:failed` (or a retry) — never an approval request. To involve a
human after a failure, the operator uses the ordinary lifecycle — inspect,
fix, re-run — or escalates the _issue_ to `factory:needs-human` for a
decision.

## Runner exit codes

| Exit | Outcome          | Meaning                                                                |
| ---: | ---------------- | ---------------------------------------------------------------------- |
|    0 | `pass`           | All steps succeeded; the run is complete. `--dry-run` also exits 0.    |
|    1 | `fail_workflow`  | A step failed (or a sentinel check refused) with no `onFail` recovery. |
|    2 | `punch_to_human` | A `human` step was reached; the run pauses for a human decision.       |

Step-level detail is available in the JSON output and the hash-chained
audit log (`detailCode` such as `STEP_NONZERO_EXIT`, `HANDOFF_INVALID`,
`SENTINEL_REFUSED`, `SENTINEL_WRITE_REFUSED`, `EXECUTION_LIMIT`,
`PUNCH_TO_HUMAN`). Note that validation/usage errors thrown before a run
starts (for example an invalid workflow file or an unapproved model) exit 1
as CLI errors, before any audit entry is written.

## Bypass evidence

The punch-out points above are exercised by the active bypass suite in
[`test/integration/stage4-bypass.test.ts`](../test/integration/stage4-bypass.test.ts):
`human-merge-gate` exit 2, the `pr request-approval` → `pr approve` ordering,
and interactive `factory:draft` → `factory:ready` are reached by positive
cases, while forged approvals, `onFail` routed to a human, non-interactive
approval, and guarded or `factory:failed` `mark-ready` are refused.
`guard-review` additionally hard-blocks fresh reviews with critical/high
findings ([`guard-review.mjs`](../scripts/workflow/guard-review.mjs), see
[GUARDS.md](GUARDS.md)). `npm run stage4:bypass` regenerates the per-case
evidence in [`punchout/bypass_evidence.jsonl`](../punchout/bypass_evidence.jsonl).
