import type { CommandMetadata } from "../command-metadata.js";

export const issueCommand: CommandMetadata = {
  name: "issue",
  help: `sfactory issue inspect <issue-number> [--json] [--view <compact|full>]
  sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]
  sfactory issue overlap <issue-number> [--json]
  sfactory issue mark-ready <issue-number>
  sfactory issue transition <issue-number> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]

Inspect and drive the issue lifecycle. mark-ready is the only way to apply or
renew factory:ready approval and is interactive by design; it records a
server-visible digest binding for the exact issue title/body. For an in-review
issue it renews only the binding and leaves lifecycle/implementation eligibility
unchanged. transition may move an issue to factory:draft, factory:in-progress,
factory:in-review, or factory:needs-human. Moving to factory:in-progress
requires explicit --claim fresh, resume, or takeover. Machine inspection is
compact by default and omits issue.body; use --json --view full when the exact
approved body is required for implementation or review. inspect also reports
optional structured acceptance-criteria entries or warnings as advisory metadata;
verification labels are never executed automatically.`,
  subcommands: {
    inspect: { flags: ["json", "view"] },
    list: { flags: ["json", "state", "limit"] },
    "mark-ready": { flags: [] },
    overlap: { flags: ["json"] },
    transition: { flags: ["json", "to", "claim"] },
  },
  json: ["inspect", "list", "overlap", "transition"],
};
