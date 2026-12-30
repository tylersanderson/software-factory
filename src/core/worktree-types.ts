import { type FactoryConfig } from "./config.js";

export interface SetupResult {
  status: "ran" | "skipped";
  reason?: string;
  commands: string[];
}

export interface ActiveWorktreeResult {
  status: "created" | "reused";
  kind: "issue" | "pr";
  number: number;
  path: string;
  branch?: string;
  port: number;
  setup?: SetupResult;
  nextAction: {
    skill: "factory-run" | "factory-triage";
    arguments: string[];
    instruction: string;
  };
  cleanupCommand: string;
  warnings: string[];
}

export interface RemovedWorktreeResult {
  status: "removed" | "missing" | "planned";
  kind: "issue" | "pr";
  number: number;
  path: string;
  deletedBranch?: string;
  wouldDeleteBranch?: string;
  plannedActions?: string[];
}

export type WorktreeResult = ActiveWorktreeResult | RemovedWorktreeResult;

export type WorktreeKind = WorktreeResult["kind"];

export interface WorktreeTarget {
  kind: WorktreeKind;
  number: number;
  primaryRoot: string;
  config: FactoryConfig;
  worktreeDir: string;
  port: number;
}

export interface WorktreePreparationState {
  schemaVersion: 1;
  path: string;
  phase: "prepared" | "copying" | "setup" | "created";
  copyComplete: boolean;
  setupComplete: boolean;
  copiedFiles: string[];
  setupCommands: string[];
  setupCommandKeys?: string[];
  activeSetupCommandKey?: string;
  setupStatus?: SetupResult["status"];
  baseRef?: string;
  baseOid?: string;
  copySourceOid?: string;
  branch?: string;
  branchOid?: string;
  updatedAt: string;
}

export interface SetupRunProgress {
  completedKeys: ReadonlySet<string>;
  forceKeys: ReadonlySet<string>;
  onStart: (key: string) => void;
  onComplete: (key: string, display: string) => void;
}

export interface IssueMetadata {
  title?: string;
  labels: string[];
}

export const WORKTREE_DIAGNOSTIC_CODES = [
  "WORKTREE_DIRECTORY_MISSING",
  "WORKTREE_NOT_REGISTERED",
  "WORKTREE_PRUNABLE",
  "WORKTREE_LOCKED",
  "WORKTREE_PREPARATION_MISSING",
  "WORKTREE_PREPARATION_INCOMPLETE",
  "WORKTREE_DIRTY",
  "WORKTREE_BRANCH_MISMATCH",
  "WORKTREE_HEAD_MOVED",
] as const;

export type WorktreeDiagnosticCode = (typeof WORKTREE_DIAGNOSTIC_CODES)[number];

export interface WorktreeDiagnostic {
  code: WorktreeDiagnosticCode;
  severity: "issue" | "warning";
  message: string;
  remediation?: string;
}

export interface WorktreeStatusResult {
  status: "status";
  kind: WorktreeKind;
  number: number;
  path: string;
  exists: boolean;
  registered: boolean;
  branch?: string;
  head?: string;
  dirty: boolean;
  locked: boolean;
  prunable: boolean;
  copyComplete?: boolean;
  setupComplete?: boolean;
  copiedFiles: string[];
  setupCommands: string[];
  branchOid?: string;
  baseOid?: string;
  copySourceOid?: string;
  ahead?: number;
  behind?: number;
  issues: string[];
  warnings: string[];
  diagnostics: WorktreeDiagnostic[];
}

export interface RepairWorktreeResult {
  status: "repaired" | "unchanged";
  kind: WorktreeKind;
  number: number;
  path: string;
  actions: string[];
  warnings: string[];
  setup?: SetupResult;
}

export interface PruneWorktreesResult {
  status: "pruned" | "unchanged";
  actions: string[];
  paths: string[];
}

export interface CreateIssueWorktreeOptions {
  noFetch?: boolean;
  reuseBranch?: boolean;
}

export interface CleanWorktreeOptions {
  force?: boolean;
  ifExists?: boolean;
  deleteBranch?: boolean;
  dryRun?: boolean;
}

export interface CreatePrWorktreeOptions {
  noFetch?: boolean;
}
