import { existsSync } from "node:fs";
import { getCurrentBranch, runGit } from "./git.js";
import { issueBranchOwnershipProblem } from "./issue-worktree.js";
import { readWorktreeState } from "./worktree-state.js";
import {
  findRegisteredWorktree,
  gitHead,
  isAncestor,
  preferredBaseRef,
  worktreeTarget,
} from "./worktree-target.js";
import {
  WorktreeDiagnostic,
  WorktreeDiagnosticCode,
  WorktreeKind,
  WorktreeStatusResult,
} from "./worktree-types.js";

function worktreeStatusInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  const target = worktreeTarget(cwd, input, kind);
  const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  const exists = existsSync(target.worktreeDir);
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  const diagnostics: WorktreeDiagnostic[] = [];
  const ref = `${kind === "pr" ? "--pr " : ""}${target.number}`;
  const repair = `sfactory worktree repair ${ref}`;
  const inspect = `sfactory worktree status ${ref}`;
  const add = (
    code: WorktreeDiagnosticCode,
    severity: WorktreeDiagnostic["severity"],
    message: string,
    remediation: string,
  ) => diagnostics.push({ code, severity, message, remediation });
  if (registered && !exists) {
    add(
      "WORKTREE_DIRECTORY_MISSING",
      "issue",
      "registered in git metadata but the working directory is missing",
      `run '${repair}' to remove the stale registration after confirming no user work needs preservation; 'sfactory worktree prune' removes orphaned registrations for all factory worktrees`,
    );
  }
  if (!registered && exists) {
    add(
      "WORKTREE_NOT_REGISTERED",
      "issue",
      "working directory exists but is not registered in git worktree metadata",
      "inspect the directory and 'git worktree list' manually; do not delete it until you have confirmed no user work needs preservation",
    );
  }
  if (registered?.prunable) {
    add(
      "WORKTREE_PRUNABLE",
      "issue",
      `git marks the worktree prunable${registered.prunableReason ? `: ${registered.prunableReason}` : ""}`,
      `run '${repair}' or 'sfactory worktree prune' after confirming the working directory is intentionally gone`,
    );
  }
  if (registered?.locked) {
    add(
      "WORKTREE_LOCKED",
      "warning",
      `worktree is locked${registered.lockedReason ? `: ${registered.lockedReason}` : ""}`,
      "inspect why git locked the worktree before changing it; locks are not removed automatically",
    );
  }
  if (!preparation && exists) {
    add(
      "WORKTREE_PREPARATION_MISSING",
      "issue",
      "factory preparation state is missing or unreadable",
      `inspect the worktree manually; run '${repair}' only after confirming the registered directory is the intended worktree`,
    );
  }
  if (preparation && (!preparation.copyComplete || !preparation.setupComplete)) {
    add(
      "WORKTREE_PREPARATION_INCOMPLETE",
      "issue",
      "factory preparation did not complete; run worktree repair or clean and recreate the worktree",
      `run '${repair}' to complete preparation; avoid clean unless the worktree has no work to preserve`,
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
    if (dirty) {
      add(
        "WORKTREE_DIRTY",
        "warning",
        "worktree has uncommitted changes",
        "inspect, commit, or otherwise preserve the changes before any forced clean",
      );
    }
    if (branch && kind === "issue") {
      const problem = issueBranchOwnershipProblem(target, branch, preparation);
      if (problem) {
        add(
          "WORKTREE_BRANCH_MISMATCH",
          "issue",
          problem,
          `inspect the branch and run 'sfactory issue inspect ${target.number}' to review ownership; do not delete the branch or worktree to resolve this`,
        );
      }
    }
    if (
      preparation?.branchOid &&
      head &&
      preparation.branchOid !== head &&
      !isAncestor(target.worktreeDir, preparation.branchOid, head)
    ) {
      add(
        "WORKTREE_HEAD_MOVED",
        "warning",
        "HEAD has moved since factory preparation completed",
        `inspect the branch history with '${inspect}' and git; the branch may have been reset, amended, or rebased, so preserve needed work before recovery`,
      );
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
    issues: diagnostics.filter((d) => d.severity === "issue").map((d) => d.message),
    warnings: diagnostics.filter((d) => d.severity === "warning").map((d) => d.message),
    diagnostics,
  };
}

export function worktreeStatus(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  return worktreeStatusInternal(cwd, input, kind);
}
