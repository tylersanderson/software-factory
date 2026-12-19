import { existsSync } from "node:fs";
import { getCurrentBranch, runGit } from "./git.js";
import { withFactoryLock } from "./lock.js";
import { issueBranchOwnershipProblem } from "./issue-worktree.js";
import { readWorktreeState } from "./worktree-state.js";
import {
  findRegisteredWorktree,
  gitHead,
  preferredBaseRef,
  worktreeTarget,
} from "./worktree-target.js";
import { WorktreeKind, WorktreeStatusResult } from "./worktree-types.js";

function worktreeStatusInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  const target = worktreeTarget(cwd, input, kind);
  const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  const exists = existsSync(target.worktreeDir);
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  const issues: string[] = [];
  const warnings: string[] = [];
  if (registered && !exists)
    issues.push("registered in git metadata but the working directory is missing");
  if (!registered && exists)
    issues.push("working directory exists but is not registered in git worktree metadata");
  if (registered?.prunable) {
    issues.push(
      `git marks the worktree prunable${registered.prunableReason ? `: ${registered.prunableReason}` : ""}`,
    );
  }
  if (registered?.locked) {
    warnings.push(
      `worktree is locked${registered.lockedReason ? `: ${registered.lockedReason}` : ""}`,
    );
  }
  if (!preparation && exists) issues.push("factory preparation state is missing or unreadable");
  if (preparation && (!preparation.copyComplete || !preparation.setupComplete)) {
    issues.push(
      "factory preparation did not complete; run worktree repair or clean and recreate the worktree",
    );
  }

  let dirty = false;
  let branch: string | undefined;
  let head: string | undefined = registered?.head;
  if (exists && registered) {
    branch = getCurrentBranch(target.worktreeDir) || undefined;
    head ??= gitHead(target.worktreeDir);
    dirty = Boolean(
      runGit(target.worktreeDir, ["status", "--porcelain=v1"], {
        allowFailure: true,
      }).stdout.trim(),
    );
    if (dirty) warnings.push("worktree has uncommitted changes");
    if (branch && kind === "issue") {
      const problem = issueBranchOwnershipProblem(target, branch, preparation);
      if (problem) issues.push(problem);
    }
    if (preparation?.branchOid && head && preparation.branchOid !== head) {
      warnings.push("HEAD has moved since factory preparation completed");
    }
  }

  let ahead: number | undefined;
  let behind: number | undefined;
  if (exists && registered && head) {
    const base = preferredBaseRef(target.primaryRoot, target.config);
    const counts = runGit(
      target.worktreeDir,
      ["rev-list", "--left-right", "--count", `${base}...HEAD`],
      {
        allowFailure: true,
      },
    );
    if (counts.ok) {
      const [left, right] = counts.stdout.trim().split(/\s+/).map(Number);
      if (Number.isFinite(left) && Number.isFinite(right)) {
        behind = left;
        ahead = right;
      }
    }
  }

  return {
    status: "status",
    kind,
    number: target.number,
    path: target.worktreeDir,
    exists,
    registered: Boolean(registered),
    ...(branch || registered?.branch ? { branch: branch ?? registered?.branch ?? "" } : {}),
    ...(head ? { head } : {}),
    dirty,
    locked: registered?.locked ?? false,
    prunable: registered?.prunable ?? false,
    ...(preparation
      ? {
          copyComplete: preparation.copyComplete,
          setupComplete: preparation.setupComplete,
          copiedFiles: preparation.copiedFiles,
          setupCommands: preparation.setupCommands,
          ...(preparation.branchOid ? { branchOid: preparation.branchOid } : {}),
          ...(preparation.baseOid ? { baseOid: preparation.baseOid } : {}),
          ...(preparation.copySourceOid ? { copySourceOid: preparation.copySourceOid } : {}),
        }
      : { copiedFiles: [], setupCommands: [] }),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
    issues,
    warnings,
  };
}

export function worktreeStatus(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  const target = worktreeTarget(cwd, input, kind);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    worktreeStatusInternal(cwd, input, kind),
  );
}
