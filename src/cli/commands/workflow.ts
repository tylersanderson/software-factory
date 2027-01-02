import type { CommandMetadata } from "../command-metadata.js";

export const workflowCommand: CommandMetadata = {
  name: "workflow",
  help: `sfactory workflow validate [--file <path>] [--json]
  sfactory workflow run [--file <path>] [--issue <n>] [--run-id <id>] [--dry-run] [--json]

Validate and execute the declarative .factory/workflow.json pipeline
(schemaVersion: 1). validate checks unique step ids, argv command arrays,
transition targets, guard-only emitsSentinel, the onFail -> human routing
ban, handoff schemas, and every agent step's model against
security.approvedModels. run executes agent/guard steps as argv arrays
without shell interpolation, enforces requiresSentinel against
digest-bound guard sentinels under .factory/sentinels/, validates
handoffSchema output, sets SFACTORY_READ_ONLY=1 for
permissions "read-only" steps, bounds maxReruns, and appends one
hash-chained audit entry per executed step attempt (hashes only, never
raw output or secrets). Exit codes: 0 pass, 1 fail_workflow, 2
punch_to_human when a human step is reached. --dry-run validates and
reports the plan without executing steps or writing sentinels/audit
records. --intentional-failure marks every audit entry in the run as an
intentional red-team/validation failure so audit report separates it
from accidental failures. Sentinels, audit records, and workflow runs
are local tamper-evident workflow evidence, never approval or merge
eligibility.`,
  subcommands: {
    validate: { flags: ["file", "json"] },
    run: { flags: ["file", "issue", "run-id", "dry-run", "intentional-failure", "json"] },
  },
  json: ["validate", "run"],
};
