import type { CommandMetadata } from "../command-metadata.js";

export const auditCommand: CommandMetadata = {
  name: "audit",
  help: `sfactory audit verify [--json]
  sfactory audit trace <run-id> [--json]
  sfactory audit report [--format <md|json>] [--output <path>] [--json]
  sfactory audit record --run-id <id> --step <name> --step-type <agent|guard|human> --outcome <pass|fail_workflow|punch_to_human> [--attempt <first-pass|rerun>] [--intentional-failure] [--exit-code <n>] [--issue <n>] [--pr <n>] [--input-hash <sha256>] [--output-hash <sha256>] [--detail-code <CODE>] [--model <name> --input-tokens <n> --output-tokens <n> --cost-usd <n> | --usage-unavailable] [--json]

Inspect and append to .factory/audit/audit.jsonl in the trusted primary
checkout. verify validates containment and the SHA-256 hash chain, exits 0 on
missing/empty or intact logs, and fails closed with AUDIT_CORRUPT on any
modified, deleted, inserted, reordered, or malformed line. trace verifies the
chain first, then prints a run's ordered steps, the earliest fail_workflow
entry as the origin failure distinct from downstream failures, and per-step
and total token/cost usage (non-agent steps carry no usage; missing agent
usage is reported as unavailable, never estimated). report derives headline
and clean E2E rates, per-step first-pass vs rerun metrics, trends, and honest
usage totals solely from verified entries; runs still pending a human decision
(punch_to_human) are excluded from the completed denominator and
intentionalFailure runs are reported separately. --output refuses symlinked
paths and protected .factory/ stores. record appends a hash-chained entry via
appendAuditEntry with validated flags; usage flags require --step-type agent
and --usage-unavailable cannot be combined with token/cost values. Audit
records are local tamper-evident workflow evidence, never approval or merge
eligibility.`,
  subcommands: {
    verify: { flags: ["json"] },
    trace: { flags: ["json"] },
    report: { flags: ["json", "format", "output"] },
    record: {
      flags: [
        "json",
        "run-id",
        "step",
        "step-type",
        "outcome",
        "attempt",
        "intentional-failure",
        "exit-code",
        "issue",
        "pr",
        "input-hash",
        "output-hash",
        "detail-code",
        "model",
        "input-tokens",
        "output-tokens",
        "cost-usd",
        "usage-unavailable",
      ],
    },
  },
  json: ["verify", "trace", "report", "record"],
};
