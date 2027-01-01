export {
  loadBaseConfig,
  loadConfig,
  loadConfigWithProvenance,
  validateConfig,
  validateLocalConfigOverride,
} from "./core/config.js";
export type {
  AgentTarget,
  AgentsConfig,
  CommandConfig,
  CopyFileConfig,
  FactoryConfig,
  InstallMode,
  LayoutConfig,
  PathScopeConfig,
  PortsConfig,
  ProjectDocumentConfig,
  ProjectDocumentRetrieval,
  RuntimeCompatibilityConfig,
  FactoryRuntimeCompatibilityFeature,
  ProviderConfig,
  ScopedVerifyCommandConfig,
  SecurityConfig,
  IsolationConfig,
  SetupCommandConfig,
  VerifyConfig,
  LocalConfigOverride,
  ConfigResolution,
} from "./core/config.js";
export { FactoryError, factoryErrorCode } from "./core/errors.js";
export type { FactoryErrorCode } from "./core/errors.js";
export {
  appendAuditEntry,
  auditInputDigest,
  verifyAuditChain,
  AUDIT_ENTRY_KIND,
  AUDIT_GENESIS_PREV_HASH,
  AUDIT_LOG_RELATIVE_PATH,
  AUDIT_SCHEMA_VERSION,
} from "./core/audit.js";
export type {
  AuditAttempt,
  AuditEntry,
  AuditEntryInput,
  AuditOutcome,
  AuditStepType,
  AuditVerificationResult,
} from "./core/audit.js";
export {
  buildAuditReport,
  formatAuditReportMarkdown,
  readVerifiedAuditEntries,
  traceAuditRun,
} from "./core/audit-analysis.js";
export type {
  AuditAttemptMetrics,
  AuditReport,
  AuditRunOriginFailure,
  AuditRunSummary,
  AuditRunTrace,
  AuditStepMetrics,
  AuditTracedStep,
  AuditUsageTotals,
} from "./core/audit-analysis.js";
export { evaluateExecCommand } from "./core/guard.js";
export type { GuardDecision, GuardOptions } from "./core/guard.js";
export {
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
  listFactoryWorktrees,
  pruneFactoryWorktrees,
  repairWorktree,
  worktreeStatus,
} from "./core/worktree.js";
export type {
  ActiveWorktreeResult,
  CleanWorktreeOptions,
  CreateIssueWorktreeOptions,
  CreatePrWorktreeOptions,
  PruneWorktreesResult,
  RemovedWorktreeResult,
  RepairWorktreeResult,
  SetupResult,
  WorktreeKind,
  WorktreeResult,
  WorktreeDiagnostic,
  WorktreeDiagnosticCode,
  WorktreeStatusResult,
} from "./core/worktree.js";
export type { WorktreeListEntry, WorktreeListResult } from "./core/worktree.js";
export { resolveFactoryPort } from "./core/ports.js";
export type { FactoryWorkspace } from "./core/ports.js";
export { syncProject } from "./sync/sync-project.js";
export type { SyncOptions, SyncResult } from "./sync/sync-project.js";
export { uninstallProject } from "./sync/uninstall.js";
export type { UninstallOptions } from "./sync/uninstall.js";
export { recoverProject } from "./sync/recover.js";
export type { RecoverProjectOptions, RecoveryResult } from "./sync/recover.js";
export type { OperationJournal } from "./sync/journal.js";
export { inspectPr } from "./core/pr-inspection.js";
export type { PrInspection } from "./core/pr-inspection.js";
export type { PrCleanupGuidance } from "./core/pr-cleanup-guidance.js";
export { runVerificationCommand } from "./core/verification.js";
export type { VerificationCommandInput, VerificationExecution } from "./core/verification.js";
export type { PrApprovalArtifact, PrExceptionKind } from "./core/pr-approvals.js";
export type { ListedPrEscalation, PrEscalationRecord } from "./core/pr-escalations.js";
export type {
  PrReviewEvidence,
  PrReviewEvidenceAssessment,
  PrReviewEvidenceScopeAssessment,
  PrReviewEvidenceStatus,
  PrReviewFindingCounts,
  PrReviewIntegrationEvidence,
  PrReviewIntegrationEvidenceAssessment,
  PrReviewIntegrationEvidenceStatus,
  PrReviewKind,
} from "./core/pr-review-evidence.js";
export { listPrApprovals, revokePrApprovals } from "./core/pr-approvals.js";
export { listPrEscalations } from "./core/pr-escalations.js";
export {
  FACTORY_CONFIG_SCHEMA_REF,
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_VERSION,
  FACTORY_LOCAL_CONFIG_PATH,
  FACTORY_LOCAL_CONFIG_SCHEMA_REF,
  FACTORY_LOCAL_CONFIG_LINKED_SCHEMA_REF,
} from "./core/config.js";
export { FACTORY_LIFECYCLE_LABELS } from "./core/config.js";
export type { FactoryLifecycleLabel } from "./core/config.js";
export {
  runWorkflow,
  validateHandoff,
  validateWorkflowDocument,
  validateWorkflowFile,
  WORKFLOW_DEFAULT_RELATIVE_PATH,
  WORKFLOW_RUN_TYPE,
  WORKFLOW_SCHEMA_VERSION,
  WORKFLOW_VALIDATE_TYPE,
} from "./core/workflow.js";
export type {
  RunWorkflowOptions,
  WorkflowDefinition,
  WorkflowExecutableStep,
  WorkflowHumanStep,
  WorkflowRunOutcome,
  WorkflowRunResult,
  WorkflowStep,
  WorkflowStepExecution,
  WorkflowStepPermissions,
  WorkflowStepType,
  WorkflowValidationResult,
} from "./core/workflow.js";
export {
  verifyGuardSentinel,
  writeGuardSentinel,
  WORKFLOW_SENTINEL_KIND,
  WORKFLOW_SENTINEL_SCHEMA_VERSION,
  WORKFLOW_SENTINELS_RELATIVE_DIR,
} from "./core/workflow-sentinels.js";
export type { WorkflowSentinel, WorkflowSentinelInput } from "./core/workflow-sentinels.js";
