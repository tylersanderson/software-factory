import type { CommandMetadata } from "../command-metadata.js";

export const prCommand: CommandMetadata = {
  name: "pr",
  help: `sfactory pr inspect <pr-number> [--json] [--detail <full|compact>]
  sfactory pr record-review --issue <issue-number> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--critical-findings <n> --high-findings <n> --medium-findings <n> --low-findings <n>] [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]
  sfactory pr request-approval <pr-number> [--json]
  sfactory pr approve <pr-number>
  sfactory pr verify <pr-number> [--json]
  sfactory pr watch <pr-number> [--json] [--detail <full|compact>] [--timeout-seconds <n>] [--interval-seconds <n>]
  sfactory pr merge-readiness <pr-number> [--json]
  sfactory pr exec <pr-number> --command <command> [--json]
  sfactory pr apply-risk-label <pr-number> [--json]
  sfactory pr approvals list [--json]
  sfactory pr approvals revoke <pr-number> [--json]
  sfactory pr approvals prune [--dry-run] [--include-malformed] [--json]
  sfactory pr escalations list [--json]

Inspect, review-evidence, escalate, approve, and verify pull requests.
record-review writes agent-generated independent-review workflow evidence
outside .factory/approvals; it is not approval or merge eligibility.
request-approval writes a digest-verified escalation record that must precede
approve; approve is interactive, requires a matching fresh escalation record,
and writes a local approval artifact; approvals list/revoke/prune manage those
artifacts; escalations list inspects the escalation record store.
merge-readiness is a read-only summary, not a merge instruction.`,
  subcommands: {
    inspect: { flags: ["json", "detail"] },
    "record-review": {
      flags: [
        "json",
        "issue",
        "head",
        "merge-base",
        "kind",
        "first-parent",
        "upstream",
        "feature-head",
        "feature-merge-base",
        "standards-findings",
        "spec-findings",
        "critical-findings",
        "high-findings",
        "medium-findings",
        "low-findings",
      ],
    },
    "request-approval": { flags: ["json"] },
    approve: { flags: [] },
    verify: { flags: ["json"] },
    watch: { flags: ["json", "detail", "timeout-seconds", "interval-seconds"] },
    "merge-readiness": { flags: ["json"] },
    exec: { flags: ["json", "command"] },
    "apply-risk-label": { flags: ["json"] },
    approvals: {
      flags: ["json", "dry-run", "include-malformed"],
      nested: { list: ["json"], revoke: ["json"], prune: ["json", "dry-run", "include-malformed"] },
    },
    escalations: {
      flags: ["json"],
      nested: { list: ["json"] },
    },
  },
  json: [
    "inspect",
    "record-review",
    "request-approval",
    "verify",
    "watch",
    "merge-readiness",
    "exec",
    "apply-risk-label",
  ],
};
