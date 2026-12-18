import { existsSync, rmSync } from "node:fs";
import { FactoryError } from "./errors.js";
import { getCurrentBranch, runGit } from "./git.js";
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
      const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
      if (options.deleteBranch === true && registered.branch) {
        assertIssueBranchOwnership(
          target,
          registered.branch,
          preparation,
          "delete its recorded branch",
        );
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
  const branchBeforeRemoval =
    getCurrentBranch(target.worktreeDir) ??
    findRegisteredWorktree(target.primaryRoot, target.worktreeDir)?.branch;
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  if (options.deleteBranch === true && branchBeforeRemoval) {
    assertIssueBranchOwnership(
      target,
      branchBeforeRemoval,
      preparation,
      "delete its checked-out branch",
    );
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
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    cleanWorktreeInternal(cwd, prInput, "pr", options),
  );
}
