# Programmatic API

The root package export is a narrow CLI-support surface for consumers that need to drive the same lifecycle operations exposed by the `sfactory` CLI. It is **pre-1.0 and experimental**. The CLI and its documented machine-readable JSON contracts are the primary integration surface.

```ts
import { validateConfig } from "sfactory";
```

Only imports from the package root are part of this surface. Deep imports into `dist/` internals are private and may change in any release.

## Stability tiers

1. **Primary:** the CLI commands, documented machine-readable JSON envelopes, structured error codes, and generated project behavior.
2. **Experimental:** the root programmatic exports documented here. Pin exact versions, review the changelog before upgrading, and expect breaking signature or behavior changes between pre-1.0 minor versions.
3. **Private:** deep imports, generated hook implementation details, host payload normalization, file layout inside `dist/`, and undocumented helper functions.

## Configuration

Exports:

- `validateConfig(input)` — validate unknown input and return a normalized `FactoryConfig`;
- `loadConfig(projectRoot)` — load the effective config, applying the bounded `.factory/config.local.json` overlay when present;
- `loadBaseConfig(projectRoot)` — load only committed `.factory/config.json`, as sync/uninstall do when generating committed files;
- `loadConfigWithProvenance(projectRoot)` — return `ConfigResolution` with effective config, committed explicit keys, local override path, and overridden local keys;
- `validateLocalConfigOverride(input)` — validate the narrow machine-local overlay shape;
- schema and lifecycle constants `FACTORY_CONFIG_SCHEMA_VERSION`, `FACTORY_CONFIG_SCHEMA_REF`, `FACTORY_CONFIG_LINKED_SCHEMA_REF`, `FACTORY_LOCAL_CONFIG_PATH`, `FACTORY_LOCAL_CONFIG_SCHEMA_REF`, `FACTORY_LOCAL_CONFIG_LINKED_SCHEMA_REF`, and `FACTORY_LIFECYCLE_LABELS` (with type `FactoryLifecycleLabel`);
- configuration types including `FactoryConfig`, `AgentsConfig`, `ProviderConfig`, `LayoutConfig`, `PortsConfig`, `SecurityConfig`, `IsolationConfig`, `VerifyConfig`, `CopyFileConfig`, `SetupCommandConfig`, `CommandConfig`, `ScopedVerifyCommandConfig`, `PathScopeConfig`, `ProjectDocumentConfig`, `ProjectDocumentRetrieval`, `RuntimeCompatibilityConfig`, `FactoryRuntimeCompatibilityFeature`, `LocalConfigOverride`, `ConfigResolution`, and `AgentTarget`.

Example:

```ts
import { validateConfig } from "sfactory";

const config = validateConfig({
  schemaVersion: 1,
  verifyCommand: "npm run verify",
});
```

Project config and local config each require exactly `"schemaVersion": 1`; missing and future versions are rejected with migration guidance. Unknown or obsolete fields are rejected. The local overlay is intentionally limited to machine preferences (`layout`, `ports`, `provider.fetch`, and viable non-`none` isolation-provider selection) and cannot weaken committed security or workflow policy. Treat returned objects as read-only policy input; do not mutate them and assume dependent defaults will be recomputed.

## Errors

Exports:

- `FactoryError` — structured error class used for stable machine-readable factory failures;
- `factoryErrorCode(error)` — extract the stable structured error code when one exists;
- `FactoryErrorCode` — union of documented structured codes.

Automation should still treat any thrown error or nonzero CLI exit as failure even when no structured code exists.

## Exec guard evaluation

Exports:

- `evaluateExecCommand(command, options?)`;
- `GuardDecision` and `GuardOptions` types.

Example:

```ts
import { evaluateExecCommand } from "sfactory";

const decision = evaluateExecCommand("gh pr merge 123", {
  workdir: process.cwd(),
});

if (!decision.allowed) console.error(decision.reason);
```

The guard is accident prevention, not a sandbox. Shell parsing can be bypassed by indirection or by a compromised agent. Do not use this API as the sole authorization mechanism for untrusted execution.

## Audit log

Exports:

- `appendAuditEntry(projectRoot, input)` — serialize and append a schema-versioned `sfactory.audit-entry` record to `.factory/audit/audit.jsonl` under the factory lock, chaining `seq`/`prevHash` and computing the SHA-256 `entryHash`;
- `verifyAuditChain(projectRoot)` — validate the chain, returning entry counts for missing/empty logs and failing closed with `AUDIT_CORRUPT` on tampering or malformed lines;
- `auditInputDigest(payload)` — SHA-256 hex digest helper for `inputHash`/`outputHash` fields;
- `AuditEntry`, `AuditEntryInput`, `AuditStepType`, `AuditAttempt`, `AuditOutcome`, and `AuditVerificationResult` types, plus the `AUDIT_ENTRY_KIND`, `AUDIT_GENESIS_PREV_HASH`, `AUDIT_LOG_RELATIVE_PATH`, and `AUDIT_SCHEMA_VERSION` constants.

Verified-read analysis exports (implemented in `src/core/audit-analysis.ts`, outside the vendored hook-runtime closure):

- `readVerifiedAuditEntries(projectRoot)` — returns the parsed entries only after `verifyAuditChain` succeeds, so analysis never consumes tampered evidence;
- `traceAuditRun(projectRoot, runId)` — orders a run's steps, reports the earliest `fail_workflow` entry as the origin failure distinct from downstream failures, and totals recorded agent usage while flagging unavailable usage (never estimating it);
- `buildAuditReport(entries)` — builds the deterministic E2E reliability report: pending `punch_to_human` runs are excluded from the completed denominator, headline and clean (`passed / (passed + accidentalFailures)`) rates separate `intentionalFailure` runs, per-step `first-pass`/`rerun` metrics, chronological trend, and honest token/cost totals;
- `formatAuditReportMarkdown(report)` — renders the report as Markdown with log-derived strings sanitized;
- `AuditReport`, `AuditRunSummary`, `AuditRunTrace`, `AuditTracedStep`, `AuditRunOriginFailure`, `AuditStepMetrics`, `AuditAttemptMetrics`, and `AuditUsageTotals` types.

Audit records are local tamper-evident workflow evidence only — never approval, authorization, or merge eligibility. Inputs and outputs are stored as digests; do not put raw issue bodies, diffs, command output, or secrets into audit fields. Agent-only usage fields are rejected on `guard`/`human` steps.

## Declarative workflow runner and sentinels

Exports:

- `validateWorkflowDocument(input, config)` — deterministic validation of unknown input as a `schemaVersion: 1` workflow document, returning `{ workflow?, problems }` with every problem collected;
- `validateWorkflowFile(projectRoot, config, file?)` — resolve and validate a workflow file (default `.factory/workflow.json`), refusing paths outside the checkout;
- `runWorkflow(projectRoot, config, options?)` — execute a validated workflow (`RunWorkflowOptions` supports `file`, `issueNumber`, `runId`, `dryRun`, `intentionalFailure`), running `agent`/`guard` steps as argv arrays without shell interpolation, enforcing `requiresSentinel`/`handoffSchema`/`permissions: "read-only"`/bounded `maxReruns`, appending hash-chained audit entries with digest-only evidence (`intentionalFailure: true` tags every entry in the run as an intentional failure), and returning `WorkflowRunResult` with outcome `pass`, `fail_workflow`, or `punch_to_human` and exit codes `0`/`1`/`2`;
- `validateHandoff(schema, document)` — evaluate the minimal handoff schema subset (`type`, `required`, `properties`, `additionalProperties`, `items`, `enum`);
- `writeGuardSentinel(projectRoot, input)` — write a digest-bound guard sentinel under `.factory/sentinels/<runId>/<stepId>.json` under the factory lock with owner-only permissions, symlink refusal, and single-emission overwrite refusal;
- `verifyGuardSentinel(projectRoot, expected)` — fail-closed sentinel verification rejecting missing, empty, malformed, tampered, non-guard, mismatched run/step/issue, broad-permission, or symlinked records;
- constants `WORKFLOW_SCHEMA_VERSION`, `WORKFLOW_DEFAULT_RELATIVE_PATH`, `WORKFLOW_VALIDATE_TYPE`, `WORKFLOW_RUN_TYPE`, `WORKFLOW_SENTINEL_SCHEMA_VERSION`, `WORKFLOW_SENTINEL_KIND`, and `WORKFLOW_SENTINELS_RELATIVE_DIR`;
- types `WorkflowDefinition`, `WorkflowStep`, `WorkflowExecutableStep`, `WorkflowHumanStep`, `WorkflowStepType`, `WorkflowStepPermissions`, `WorkflowStepExecution`, `WorkflowRunOutcome`, `WorkflowRunResult`, `WorkflowValidationResult`, `WorkflowSentinel`, and `WorkflowSentinelInput`.

`runWorkflow` executes configured step commands in the trusted checkout; like `runVerificationCommand`, it is a primitive for trusted workflow definitions, not a safe executor for untrusted input. Sentinel and audit records remain local tamper-evident workflow evidence, never approval or merge eligibility.

## Worktree lifecycle

Exports include:

- `createIssueWorktree(cwd, issueInput, slugInput?, prefixInput?, options?)`;
- `cleanIssueWorktree(cwd, issueInput, options?)`;
- `createPrWorktree(cwd, prInput, options?)`;
- `cleanPrWorktree(cwd, prInput, options?)`;
- `worktreeStatus(cwd, input, kind)`;
- `listFactoryWorktrees(cwd)`;
- `repairWorktree(cwd, input, kind)`;
- `pruneFactoryWorktrees(cwd)`;
- associated result and option types, including `CleanWorktreeOptions`, `WorktreeListEntry`, and `WorktreeListResult`.

These functions perform real filesystem and git mutations. They resolve repository layout, invoke `git` and sometimes `gh`, acquire factory mutation locks, and may run configured copy/setup commands. Do not invoke them inside attacker-controlled checkouts or with attacker-controlled configuration without the same trust analysis documented in [security.md](security.md).

Untrusted-author/control-plane exceptions require a valid local approval artifact created through the interactive CLI. Neither artifacts nor any other mechanism makes untrusted code safe, and library callers must not treat artifact files as agent-writable authority.

## PR inspection and verification primitives

Exports include:

- `inspectPr(projectRoot, prNumber, config)` and `PrInspection` — server-side PR metadata, trust/control-plane/risk classification, approval state (including the additive best-effort exact head/base `headBaseMismatch` diagnostic, visible when approval is otherwise unsatisfied), independent-review evidence status, and optional merged-PR cleanup guidance without executing PR-controlled code; `PrCleanupGuidance` describes that dry-run-only operator guidance shape, while `PrReviewEvidence`, `PrReviewEvidenceStatus`, `PrReviewKind`, `PrReviewIntegrationEvidence`, `PrReviewEvidenceAssessment`, `PrReviewEvidenceScopeAssessment`, `PrReviewIntegrationEvidenceAssessment`, `PrReviewIntegrationEvidenceStatus`, and `PrReviewFindingCounts` describe the typed review-evidence shape;
- `runVerificationCommand(config, cwd, command, mode)`, `VerificationCommandInput`, and `VerificationExecution` — execute a root shell command string or a structured/explicit-shell command object in `host` or configured `isolated` mode, honoring `verify.timeoutSeconds` and explicit `verify.passEnv`;
- `listPrApprovals(projectRoot)` and `revokePrApprovals(projectRoot, prNumber)` — inspect or remove local PR approval artifacts under `.factory/approvals/`;
- `PrApprovalArtifact` and `PrExceptionKind` types for interpreting the approval contract.

These are primitives, not a complete safe automation workflow. `runVerificationCommand` executes the caller-provided command; use `isolated` mode for PR-controlled content and ensure the worktree/config trust boundary is correct. In isolated mode, missing Docker/Podman/custom-runner configuration fails closed with `ISOLATION_UNAVAILABLE`. Host mode exposes the machine to the executed code.

## Ports

`resolveFactoryPort` exposes the deterministic port calculation used by the CLI's `port` commands. Its workspace-kind input type is exported as `FactoryWorkspace`.

## Managed installation lifecycle

Exports:

- `syncProject(projectRoot, options?)`;
- `uninstallProject(projectRoot, options?)`;
- `recoverProject(projectRoot, options?)`;
- associated `SyncOptions`, `SyncResult`, `UninstallOptions`, `RecoverProjectOptions`, `RecoveryResult`, and nested `OperationJournal` types.

`SyncOptions` is limited to the public sync controls `check`, `dryRun`, `force`, and `packageScripts`. `UninstallOptions` is limited to `check`, `dryRun`, `force`, and `includeConfig`. Installer configuration injection and operation-journal recovery controls are private implementation details; the public functions reject them at runtime as well as omitting them from the exported types.

Example dry-run inspection:

```ts
import { syncProject } from "sfactory";

const plan = syncProject(process.cwd(), { dryRun: true });
console.log(plan.actions, plan.conflicts);
```

These functions may write managed files, edit merged host hook files, write backups, manipulate operation journals, and change project state unless run in dry-run/check modes. Prefer the CLI for normal operation. Programmatic callers are responsible for presenting destructive or force options clearly to their users.

## Versioning expectations

Breaking surfaces while pre-1.0 include exported names, argument shapes, result shapes, error behavior, generated files, CLI output contracts, configuration semantics, skills/prompt workflow semantics, and hook behavior. Pin exact versions and validate upgrades in an isolated fixture before production use. The canonical cross-surface rules are in [compatibility.md](compatibility.md).
