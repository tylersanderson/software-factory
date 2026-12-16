export { DEFAULT_CONFIG, loadConfig, validateConfig } from "./core/config.js";
export type {
  AgentTarget,
  AgentsConfig,
  CopyFileConfig,
  FactoryConfig,
  LayoutConfig,
  PortsConfig,
  ProviderConfig,
  SetupCommandConfig,
} from "./core/config.js";
export { evaluateExecCommand } from "./core/guard.js";
export type { GuardDecision, GuardOptions } from "./core/guard.js";
export {
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
} from "./core/worktree.js";
export type {
  ActiveWorktreeResult,
  CreateIssueWorktreeOptions,
  CreatePrWorktreeOptions,
  RemovedWorktreeResult,
  SetupResult,
  WorktreeResult,
} from "./core/worktree.js";
export {
  branchTypeFromLabels,
  issueBranchName,
  issueWorktreeName,
  prWorktreeName,
  renderWorktreeName,
  slugify,
} from "./core/slug.js";
export { resolveFactoryPort } from "./core/ports.js";
export { AGENT_ADAPTERS } from "./agents/adapters.js";
export type { AgentAdapter } from "./agents/adapters.js";
export { syncProject } from "./sync/sync-project.js";
export type { SyncOptions, SyncResult } from "./sync/sync-project.js";
export { uninstallProject } from "./sync/uninstall.js";
export type { UninstallOptions } from "./sync/uninstall.js";
