import { existsSync, rmSync } from "node:fs";
import { FactoryError } from "./errors.js";
import { inferCliPrefix } from "./cli-invocation.js";
import { getCurrentBranch, runGit, type WorktreeInfo } from "./git.js";
import { withFactoryLock } from "./lock.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { assertIssueBranchOwnership } from "./issue-worktree.js";
import { readWorktreeState, worktreeStatePath } from "./worktree-state.js";
import { findRegisteredWorktree, refExists, worktreeTarget } from "./worktree-target.js";
import {
  CleanWorktreeOptions,
  RemovedWorktreeResult,
  WorktreeKind,
  WorktreeTarget,
} from "./worktree-types.js";

function assertRegisteredCleanableWorktree(
  target: WorktreeTarget,
  registered: WorktreeInfo | undefined,
): asserts registered is WorktreeInfo {
  if (!registered) {
    throw new FactoryError(
      "WORKTREE_INVALID",
      `worktree directory exists but is not registered in git worktree metadata: ${target.worktreeDir}. Inspect it manually, run ` +
        `${inferCliPrefix(target.primaryRoot)} worktree repair` +
        " if it is a displaced git worktree, or remove/rename it before cleaning.",
    );
  }
  if (registered.locked) {
    throw new FactoryError(
      "WORKTREE_INVALID",
      `worktree is locked${registered.lockedReason ? `: ${registered.lockedReason}` : ""}; unlock it with 'git worktree unlock ${target.worktreeDir}' after review before cleaning`,
    );
  }
}

function assertPreviewedBranchDeletion(
  target: WorktreeTarget,
  branch: string | undefined,
  options: CleanWorktreeOptions,
): void {
  if (
    options.deleteBranch !== true ||
    target.kind !== "issue" ||
    !branch ||
    branch === target.config.baseBranch ||
    !refExists(target.primaryRoot, `refs/heads/${branch}`) ||
    options.force === true
  ) {
    return;
  }
  const merged = runGit(
    target.primaryRoot,
    ["merge-base", "--is-ancestor", branch, target.config.baseBranch],
    { allowFailure: true },
  );
  if (!merged.ok) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `dry run: branch '${branch}' is not merged into ${target.config.baseBranch}; deleting it without --force would fail. Inspect it with 'git log ${target.config.baseBranch}..${branch}' or rerun --dry-run with --force to preview forced deletion.`,
    );
  }
}

function deleteIssueBranchAfterRemoval(
  target: WorktreeTarget,
  branch: string | undefined,
  options: CleanWorktreeOptions,
): string | undefined {
  if (
    options.deleteBranch !== true ||
    target.kind !== "issue" ||
    !branch ||
    branch === target.config.baseBranch ||
    !refExists(target.primaryRoot, `refs/heads/${branch}`)
  ) {
    return undefined;
  }
  const deleteMode = options.force === true ? "-D" : "-d";
  const deleted = runGit(target.primaryRoot, ["branch", deleteMode, branch], {
    allowFailure: true,
  });
  if (!deleted.ok) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `worktree was removed, but branch '${branch}' was not deleted: ${sanitizeProcessOutput(deleted.stderr || deleted.stdout, 400)}. ` +
        `Inspect it with 'git log ${target.config.baseBranch}..${branch}'; use --force with --delete-branch only if its commits are intentionally abandoned.`,
    );
  }
  return branch;
}

function cleanWorktreeInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  if (!existsSync(target.worktreeDir)) {
    const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (registered) {
      assertRegisteredCleanableWorktree(target, registered);
      const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
      if (options.deleteBranch === true && registered.branch) {
        assertIssueBranchOwnership(
          target,
          registered.branch,
          preparation,
          "delete its recorded branch",
        );
      }
      assertPreviewedBranchDeletion(target, registered.branch, options);
      if (options.dryRun === true) {
        const plannedActions = [
          `remove stale git worktree registration for ${target.worktreeDir}`,
          "remove factory preparation state",
        ];
        let plannedBranch: string | undefined;
        if (
          options.deleteBranch === true &&
          target.kind === "issue" &&
          registered.branch &&
          registered.branch !== target.config.baseBranch &&
          refExists(target.primaryRoot, `refs/heads/${registered.branch}`)
        ) {
          plannedBranch = registered.branch;
          plannedActions.push(
            `delete local branch ${registered.branch} with ${options.force === true ? "-D" : "-d"}`,
          );
        }
        return {
          status: "planned",
          kind,
          number: target.number,
          path: target.worktreeDir,
          plannedActions,
          ...(plannedBranch ? { wouldDeleteBranch: plannedBranch } : {}),
        };
      }
      runGit(target.primaryRoot, ["worktree", "remove", "--force", target.worktreeDir]);
      const deletedBranch = deleteIssueBranchAfterRemoval(target, registered.branch, options);
      rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
      return {
        status: "removed",
        kind,
        number: target.number,
        path: target.worktreeDir,
        ...(deletedBranch ? { deletedBranch } : {}),
      };
    }
    if (options.ifExists === true) {
      return {
        status: "missing",
        kind,
        number: target.number,
        path: target.worktreeDir,
      };
    }
    const label = kind === "pr" ? "PR worktree" : "worktree";
    throw new FactoryError(
      "WORKTREE_INVALID",
      `${label} directory not found: ${target.worktreeDir}. Use --if-exists when missing worktrees are acceptable.`,
    );
  }
  const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  assertRegisteredCleanableWorktree(target, registered);
  const branchBeforeRemoval = getCurrentBranch(target.worktreeDir) || registered.branch;
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  if (options.deleteBranch === true && branchBeforeRemoval) {
    assertIssueBranchOwnership(
      target,
      branchBeforeRemoval,
      preparation,
      "delete its checked-out branch",
    );
  }
  assertPreviewedBranchDeletion(target, branchBeforeRemoval, options);
  if (options.dryRun === true) {
    const dirty = Boolean(
      runGit(target.worktreeDir, ["status", "--porcelain=v1"], {
        allowFailure: true,
      }).stdout.trim(),
    );
    if (dirty && options.force !== true) {
      throw new FactoryError(
        "WORKTREE_INVALID",
        `worktree has uncommitted or untracked changes: ${target.worktreeDir}. Review them or rerun --dry-run with --force to preview forced removal.`,
      );
    }
    const plannedActions = [
      `${options.force === true ? "force-remove" : "remove"} git worktree ${target.worktreeDir}`,
      "remove factory preparation state",
    ];
    let plannedBranch: string | undefined;
    if (
      options.deleteBranch === true &&
      target.kind === "issue" &&
      branchBeforeRemoval &&
      branchBeforeRemoval !== target.config.baseBranch &&
      refExists(target.primaryRoot, `refs/heads/${branchBeforeRemoval}`)
    ) {
      plannedBranch = branchBeforeRemoval;
      plannedActions.push(
        `delete local branch ${branchBeforeRemoval} with ${options.force === true ? "-D" : "-d"}`,
      );
    }
    return {
      status: "planned",
      kind,
      number: target.number,
      path: target.worktreeDir,
      plannedActions,
      ...(plannedBranch ? { wouldDeleteBranch: plannedBranch } : {}),
    };
  }
  runGit(
    target.primaryRoot,
    ["worktree", "remove", ...(options.force === true ? ["--force"] : []), target.worktreeDir],
    { allowFailure: false },
  );
  const deletedBranch = deleteIssueBranchAfterRemoval(target, branchBeforeRemoval, options);
  rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
  return {
    status: "removed",
    kind,
    number: target.number,
    path: target.worktreeDir,
    ...(deletedBranch ? { deletedBranch } : {}),
  };
}

export function cleanIssueWorktree(
  cwd: string,
  issueInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  if (options.dryRun === true) return cleanWorktreeInternal(cwd, issueInput, "issue", options);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    cleanWorktreeInternal(cwd, issueInput, "issue", options),
  );
}

export function cleanPrWorktree(
  cwd: string,
  prInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  if (options.dryRun === true) return cleanWorktreeInternal(cwd, prInput, "pr", options);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    cleanWorktreeInternal(cwd, prInput, "pr", options),
  );
}
