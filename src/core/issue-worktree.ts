import { existsSync, rmSync } from "node:fs";
import { FactoryError } from "./errors.js";
import { getCurrentBranch, runCommand, runGit } from "./git.js";
import { githubRepoArgs } from "./github.js";
import { assertIssueImplementationAllowed, loadIssueLifecycleInspection } from "./lifecycle.js";
import { withFactoryLock } from "./lock.js";
import { branchTypeFromLabels, issueBranchName, slugify } from "./slug.js";
import { activeWorktreeResult, prepareWorktree } from "./worktree-prepare.js";
import { readWorktreeState, worktreeStatePath } from "./worktree-state.js";
import {
  assertReusableWorktree,
  baseRef,
  findRegisteredWorktree,
  findWorktreeForBranch,
  gitHead,
  isAncestor,
  refExists,
  worktreeTarget,
} from "./worktree-target.js";
import {
  ActiveWorktreeResult,
  CreateIssueWorktreeOptions,
  IssueMetadata,
  SetupResult,
  WorktreePreparationState,
  WorktreeTarget,
} from "./worktree-types.js";

function getIssueMetadata(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): { metadata: IssueMetadata; warnings: string[] } {
  const result = runCommand(
    "gh",
    [
      "issue",
      "view",
      String(issueNumber),
      "--json",
      "title,labels",
      ...githubRepoArgs(primaryRoot, remote),
    ],
    primaryRoot,
    { allowFailure: true },
  );
  const fallback = {
    metadata: { labels: [] },
    warnings: [
      `unable to load issue #${issueNumber} metadata; using fallback title 'work' and branch prefix 'chore'`,
    ],
  };
  if (!result.ok || !result.stdout.trim()) return fallback;
  try {
    const parsed = JSON.parse(result.stdout) as { title?: string; labels?: { name?: string }[] };
    return {
      metadata: {
        ...(parsed.title ? { title: parsed.title } : {}),
        labels: (parsed.labels ?? []).map((label) => label.name ?? "").filter(Boolean),
      },
      warnings: [],
    };
  } catch {
    return fallback;
  }
}

function localIssueBranches(primaryRoot: string, issueNumber: number): string[] {
  const result = runGit(primaryRoot, ["for-each-ref", "--format=%(refname:short)", "refs/heads"], {
    allowFailure: true,
  });
  if (!result.ok) return [];
  const pattern = new RegExp(`^[^/]+/issue-${issueNumber}(?:-|$)`);
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => pattern.test(line))
    .sort();
}

function isIssueBranchForNumber(branch: string, issueNumber: number): boolean {
  return new RegExp(`^[^/]+/issue-${issueNumber}(?:-|$)`).test(branch);
}

export function issueBranchOwnershipProblem(
  target: WorktreeTarget,
  branch: string,
  preparation: WorktreePreparationState | null,
): string | null {
  if (target.kind !== "issue") return null;
  if (preparation?.branch) {
    return branch === preparation.branch
      ? null
      : `worktree is on branch '${branch}', but factory preparation recorded '${preparation.branch}'`;
  }
  return isIssueBranchForNumber(branch, target.number)
    ? null
    : `worktree is on branch '${branch}', which does not match the factory issue-branch pattern for issue #${target.number}`;
}

export function assertIssueBranchOwnership(
  target: WorktreeTarget,
  branch: string,
  preparation: WorktreePreparationState | null,
  action: string,
): void {
  const problem = issueBranchOwnershipProblem(target, branch, preparation);
  if (problem) {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `${problem}; refusing to ${action} because that could affect an unrelated user branch. Clean or repair the worktree only after reviewing its branch state.`,
    );
  }
}

function createIssueWorktreeInternal(
  cwd: string,
  issueInput: string,
  slugInput?: string,
  prefixInput?: string,
  options: CreateIssueWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  if (options.noFetch) {
    target.config = {
      ...target.config,
      provider: { ...target.config.provider, fetch: false },
    };
  }
  const { primaryRoot, config, worktreeDir } = target;

  const warnings: string[] = [];
  let metadata: IssueMetadata = { labels: [] };
  if (config.security.lifecycleMode === "strict") {
    const lifecycle = loadIssueLifecycleInspection(primaryRoot, target.number, config);
    assertIssueImplementationAllowed(lifecycle);
    metadata = {
      ...(lifecycle.issue.title ? { title: lifecycle.issue.title } : {}),
      labels: lifecycle.issue.labels,
    };
  } else if (!slugInput || !prefixInput) {
    const issueMetadata = getIssueMetadata(primaryRoot, target.number, config.provider.remote);
    metadata = issueMetadata.metadata;
    warnings.push(...issueMetadata.warnings);
  }
  const slug = slugify(slugInput ?? metadata.title ?? "work") || "work";
  const prefix = prefixInput ?? branchTypeFromLabels(metadata.labels);
  let branch = issueBranchName(target.number, slug, prefix);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    const currentBranch = getCurrentBranch(worktreeDir);
    if (currentBranch !== branch) {
      throw new Error(
        `existing worktree for issue #${target.number} is on branch '${currentBranch || "unknown"}', expected '${branch}'. Clean it and recreate the worktree instead of reusing ambiguous state.`,
      );
    }
    const priorPreparation = readWorktreeState(primaryRoot, worktreeDir);
    const currentHead = gitHead(worktreeDir);
    if (!priorPreparation) {
      warnings.push(
        "factory preparation provenance is missing or unreadable; copy/setup state will be rebuilt before reuse",
      );
    } else if (
      priorPreparation.branchOid &&
      currentHead &&
      priorPreparation.branchOid !== currentHead &&
      !isAncestor(worktreeDir, priorPreparation.branchOid, currentHead)
    ) {
      warnings.push(
        `branch '${branch}' is not a fast-forward of the OID recorded during factory preparation; it may have been reset or rebased outside this worktree. Inspect it before relying on reused state.`,
      );
    }
    const setup = prepareWorktree(primaryRoot, worktreeDir, config, { enabled: true }, warnings);
    return activeWorktreeResult(target, "reused", currentBranch, setup, warnings);
  }

  const staleRegistration = findRegisteredWorktree(primaryRoot, worktreeDir);
  if (staleRegistration) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir]);
  }

  const canonicalCheckedOut = findWorktreeForBranch(primaryRoot, branch);
  if (canonicalCheckedOut) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${canonicalCheckedOut}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const canonicalBranchExists = refExists(primaryRoot, `refs/heads/${branch}`);
  const issueBranches = localIssueBranches(primaryRoot, target.number);
  const alternateBranches = issueBranches.filter((candidate) => candidate !== branch);
  if (canonicalBranchExists && options.reuseBranch !== true) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `branch '${branch}' already exists but is not checked out at ${worktreeDir}; refusing to reuse it implicitly. ` +
        `Inspect it with 'git log ${config.baseBranch}..${branch}', delete it with 'git branch -D ${branch}' if abandoned, or rerun with --reuse-branch to continue it intentionally.`,
    );
  }
  if (!canonicalBranchExists && alternateBranches.length > 0) {
    if (options.reuseBranch !== true) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `existing branch(es) for issue #${target.number} do not match the canonical branch '${branch}': ${alternateBranches.join(", ")}. ` +
          `This usually means issue metadata was unavailable or changed when the branch was created. Delete/rename the stale branch or rerun with --reuse-branch to reuse it intentionally.`,
      );
    }
    if (alternateBranches.length > 1) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `multiple existing branches match issue #${target.number}: ${alternateBranches.join(", ")}; refusing to choose one implicitly`,
      );
    }
    branch = alternateBranches[0]!;
    warnings.push(
      `reusing existing non-canonical issue branch '${branch}' because --reuse-branch was explicit`,
    );
  } else if (canonicalBranchExists) {
    warnings.push(`reusing existing issue branch '${branch}' because --reuse-branch was explicit`);
  }

  const existingWorktree = findWorktreeForBranch(primaryRoot, branch);
  if (existingWorktree) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${existingWorktree}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  warnings.push(...selectedBaseRef.warnings);
  if (!selectedBaseRef.exists) {
    throw new Error(
      `configured base branch '${config.baseBranch}' was not found locally or at '${config.provider.remote}/${config.baseBranch}'; fix baseBranch/provider.remote or fetch the repository before creating a worktree`,
    );
  }
  const branchExistedBeforeCreate = refExists(primaryRoot, `refs/heads/${branch}`);
  if (branchExistedBeforeCreate) {
    runGit(primaryRoot, ["worktree", "add", worktreeDir, branch]);
  } else {
    runGit(primaryRoot, ["worktree", "add", "-b", branch, worktreeDir, selectedBaseRef.ref]);
  }

  const branchOidAtCreation = runGit(primaryRoot, ["rev-parse", branch], {
    allowFailure: true,
  }).stdout.trim();

  let setup: SetupResult;
  try {
    setup = prepareWorktree(primaryRoot, worktreeDir, config, { enabled: true }, warnings);
  } catch (error) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    const branchOidAfterFailure = runGit(primaryRoot, ["rev-parse", branch], {
      allowFailure: true,
    }).stdout.trim();
    if (
      !branchExistedBeforeCreate &&
      branchOidAtCreation &&
      branchOidAfterFailure === branchOidAtCreation
    ) {
      runGit(primaryRoot, ["branch", "-D", branch], { allowFailure: true });
    }
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw error;
  }
  return activeWorktreeResult(target, "created", branch, setup, warnings);
}

export function createIssueWorktree(
  cwd: string,
  issueInput: string,
  slugInput?: string,
  prefixInput?: string,
  options: CreateIssueWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    createIssueWorktreeInternal(cwd, issueInput, slugInput, prefixInput, options),
  );
}
