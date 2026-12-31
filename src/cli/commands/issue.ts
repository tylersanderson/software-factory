import type { CommandMetadata } from "../command-metadata.js";

export const issueCommand: CommandMetadata = {
  name: "issue",
  help: `sfactory issue inspect <issue-number> [--json] [--view <compact|full>]
  sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]
  sfactory issue overlap <issue-number> [--json]
  sfactory issue spec-check <issue-number> [--json]
  sfactory issue mark-ready <issue-number> [<issue-number>...] [--edit]
  sfactory issue transition <issue-number> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]

Inspect and drive the issue lifecycle. mark-ready is the only way to apply or
renew factory:ready approval and is interactive by design; it records a
server-visible digest binding for the exact issue title/body. It shows advisory
spec-check findings and the issue URL, displays the complete specification via
$PAGER or a bounded evidence block, accepts multiple issues for sequential
per-issue review, and supports --edit to revise the body in $VISUAL/$EDITOR
before approval. spec-check is a read-only advisory lint of the specification
contract; it never mutates issue state or readiness. For an in-review
issue it renews only the binding and leaves lifecycle/implementation eligibility
unchanged. transition may move an issue to factory:draft, factory:in-progress,
factory:in-review, factory:needs-human, or factory:failed. Use factory:failed
for automated workflow failures and factory:needs-human for human decisions; a
failed issue must return to factory:draft before mark-ready can approve it.
Moving to factory:in-progress
requires explicit --claim fresh, resume, or takeover. Machine inspection is
compact by default and omits issue.body; use --json --view full when the exact
approved body is required for implementation or review. inspect also reports
optional structured acceptance-criteria entries or warnings as advisory metadata;
verification labels are never executed automatically.`,
  subcommands: {
    inspect: { flags: ["json", "view"] },
    list: { flags: ["json", "state", "limit"] },
    "mark-ready": { flags: ["edit"] },
    overlap: { flags: ["json"] },
    "spec-check": { flags: ["json"] },
    transition: { flags: ["json", "to", "claim"] },
  },
  json: ["inspect", "list", "overlap", "spec-check", "transition"],
};
