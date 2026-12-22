import { existsSync } from "node:fs";
import { inferCliPrefix } from "./cli-invocation.js";
import { FactoryError } from "./errors.js";
import { runGit } from "./git.js";
import type { PrHeadMetadata } from "./pr-metadata.js";
import { issueNumberFromBranch } from "./slug.js";
import { cleanIssueWorktree } from "./worktree-clean.js";
import { findRegisteredWorktree, worktreeTarget } from "./worktree-target.js";
import type { RemovedWorktreeResult } from "./worktree-types.js";

export interface PrCleanupGuidance {
  issue: number;
  worktreePath: string;
  branch: string;
  headSha: string;
  command: string;
  dryRun: true;
  operatorMustRun: true;
  wouldDeleteBranch: string;
  plannedActions: string[];
}

function worktreeDirtyOrUnreadable(worktreeDir: string): boolean {
  if (!existsSync(worktreeDir)) return false;
  const status = runGit(worktreeDir, ["status", "--porcelain=v1"], { allowFailure: true });
  return !status.ok || Boolean(status.stdout.trim());
}

function previewCleanup(
  primaryRoot: string,
  issueNumber: number,
  force: boolean,
): RemovedWorktreeResult {
  return cleanIssueWorktree(primaryRoot, String(issueNumber), {
    dryRun: true,
    deleteBranch: true,
    ...(force ? { force: true } : {}),
  });
}

export function buildPrCleanupGuidance(
  primaryRoot: string,
  metadata: PrHeadMetadata,
): PrCleanupGuidance | undefined {
  if (!metadata.merged) return undefined;
  const issueNumber = issueNumberFromBranch(metadata.headRefName);
  if (issueNumber === undefined) return undefined;

  let target: ReturnType<typeof worktreeTarget>;
  let registered: ReturnType<typeof findRegisteredWorktree>;
  try {
    target = worktreeTarget(primaryRoot, String(issueNumber), "issue");
    registered = findRegisteredWorktree(primaryRoot, target.worktreeDir);
  } catch (error) {
    if (error instanceof FactoryError) return undefined;
    throw error;
  }
  if (!registered || registered.branch !== metadata.headRefName) return undefined;
  if (!registered.head || registered.head.toLowerCase() !== metadata.headRefOid) {
    return undefined;
  }
  if (worktreeDirtyOrUnreadable(target.worktreeDir)) return undefined;

  let preview: RemovedWorktreeResult;
  let forcePreview = false;
  try {
    preview = previewCleanup(primaryRoot, issueNumber, false);
  } catch (error) {
    if (!(error instanceof FactoryError)) throw error;
    if (error.code !== "WORKTREE_BRANCH_EXISTS") return undefined;
    try {
      preview = previewCleanup(primaryRoot, issueNumber, true);
      forcePreview = true;
    } catch (forceError) {
      if (forceError instanceof FactoryError) return undefined;
      throw forceError;
    }
  }

  if (
    preview.status !== "planned" ||
    preview.wouldDeleteBranch !== metadata.headRefName ||
    !preview.plannedActions
  ) {
    return undefined;
  }
  return {
    issue: issueNumber,
    worktreePath: target.worktreeDir,
    branch: metadata.headRefName,
    headSha: metadata.headRefOid,
    command:
      `${inferCliPrefix(primaryRoot)} worktree clean ${issueNumber} --dry-run --delete-branch` +
      (forcePreview ? " --force" : ""),
    dryRun: true,
    operatorMustRun: true,
    wouldDeleteBranch: preview.wouldDeleteBranch,
    plannedActions: preview.plannedActions,
  };
}
