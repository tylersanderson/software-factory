import { FactoryError } from "./errors.js";

/**
 * Pure issue-branch selection logic: given already-probed git state, decide
 * which branch an issue worktree may use or refuse with a structured error.
 * Kept free of git/filesystem effects so the decision matrix is unit-testable
 * without a repository; callers probe inputs and apply the decision.
 */
export interface IssueBranchSelectionInput {
  issueNumber: number;
  canonicalBranch: string;
  canonicalBranchExists: boolean;
  alternateBranches: string[];
  reuseBranch: boolean;
  baseBranch: string;
  worktreeDir: string;
}

export interface IssueBranchSelection {
  branch: string;
  warnings: string[];
}

export function planIssueBranchSelection(input: IssueBranchSelectionInput): IssueBranchSelection {
  const warnings: string[] = [];
  const {
    issueNumber,
    canonicalBranch,
    canonicalBranchExists,
    alternateBranches,
    reuseBranch,
    baseBranch,
    worktreeDir,
  } = input;

  if (canonicalBranchExists && !reuseBranch) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `branch '${canonicalBranch}' already exists but is not checked out at ${worktreeDir}; refusing to reuse it implicitly. ` +
        `Inspect it with 'git log ${baseBranch}..${canonicalBranch}', delete it with 'git branch -D ${canonicalBranch}' if abandoned, or rerun with --reuse-branch to continue it intentionally.`,
    );
  }
  if (!canonicalBranchExists && alternateBranches.length > 0) {
    if (!reuseBranch) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `existing branch(es) for issue #${issueNumber} do not match the canonical branch '${canonicalBranch}': ${alternateBranches.join(", ")}. ` +
          `This usually means issue metadata was unavailable or changed when the branch was created. Delete/rename the stale branch or rerun with --reuse-branch to reuse it intentionally.`,
      );
    }
    if (alternateBranches.length > 1) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `multiple existing branches match issue #${issueNumber}: ${alternateBranches.join(", ")}; refusing to choose one implicitly`,
      );
    }
    warnings.push(
      `reusing existing non-canonical issue branch '${alternateBranches[0]!}' because --reuse-branch was explicit`,
    );
    return { branch: alternateBranches[0]!, warnings };
  }
  if (canonicalBranchExists) {
    warnings.push(
      `reusing existing issue branch '${canonicalBranch}' because --reuse-branch was explicit`,
    );
  }
  return { branch: canonicalBranch, warnings };
}
