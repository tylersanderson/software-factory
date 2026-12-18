import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { type FactoryConfig, loadConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import {
  getPrimaryCheckoutRoot,
  getRepositoryRoot,
  isLinkedWorktree,
  listWorktrees,
  runGit,
} from "./git.js";
import { parsePositiveInteger } from "./number.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { resolveFactoryPort } from "./ports.js";
import { issueWorktreeName, prWorktreeName } from "./slug.js";
import { WorktreeKind, WorktreeTarget } from "./worktree-types.js";

export function repoContext(cwd: string): {
  primaryRoot: string;
  parentDir: string;
  repoName: string;
  config: FactoryConfig;
} {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  return {
    primaryRoot,
    parentDir: path.resolve(primaryRoot, config.layout.worktreeParent),
    repoName: path.basename(primaryRoot),
    config,
  };
}

export function worktreeTarget(cwd: string, input: string, kind: WorktreeKind): WorktreeTarget {
  const number = parsePositiveInteger(input, kind === "pr" ? "PR number" : "issue number");
  const { primaryRoot, parentDir, repoName, config } = repoContext(cwd);
  const name =
    kind === "pr"
      ? prWorktreeName(repoName, number, config.layout.prName)
      : issueWorktreeName(repoName, number, config.layout.issueName);
  return {
    kind,
    number,
    primaryRoot,
    config,
    worktreeDir: path.join(parentDir, name),
    port: resolveFactoryPort(kind, number, config.ports),
  };
}

export function realPathSafe(target: string): string {
  try {
    return path.normalize(realpathSync.native(target));
  } catch {
    return path.normalize(target);
  }
}

function isManagedLinkedWorktree(dir: string, primaryRoot: string): boolean {
  if (!existsSync(dir)) return false;
  if (!isLinkedWorktree(dir)) return false;
  const top = getRepositoryRoot(dir);
  if (!top) return false;
  return (
    realPathSafe(top) === realPathSafe(dir) &&
    realPathSafe(getPrimaryCheckoutRoot(dir)) === realPathSafe(primaryRoot)
  );
}

export function assertReusableWorktree(worktreeDir: string, primaryRoot: string): void {
  if (
    !isManagedLinkedWorktree(worktreeDir, primaryRoot) ||
    !findRegisteredWorktree(primaryRoot, worktreeDir)
  ) {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `directory already exists and is not a registered linked worktree for this repo: ${worktreeDir}`,
    );
  }
}

export function findRegisteredWorktree(primaryRoot: string, worktreeDir: string) {
  return listWorktrees(primaryRoot).find(
    (worktree) => realPathSafe(worktree.path) === realPathSafe(worktreeDir),
  );
}

export function findWorktreeForBranch(primaryRoot: string, branch: string): string | undefined {
  return listWorktrees(primaryRoot).find((worktree) => worktree.branch === branch)?.path;
}

export function refExists(cwd: string, ref: string): boolean {
  return runGit(cwd, ["show-ref", "--verify", "--quiet", ref], { allowFailure: true }).ok;
}

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return runGit(cwd, ["merge-base", "--is-ancestor", ancestor, descendant], {
    allowFailure: true,
  }).ok;
}

export function baseRef(
  primaryRoot: string,
  config: FactoryConfig,
): { ref: string; exists: boolean; warnings: string[] } {
  const remote = config.provider.remote;
  const remoteBranch = `${remote}/${config.baseBranch}`;
  const remoteRef = `refs/remotes/${remote}/${config.baseBranch}`;
  const warnings: string[] = [];
  let fetchResult: { ok: boolean; stdout: string; stderr: string } | undefined;
  if (config.provider.fetch) {
    fetchResult = runGit(primaryRoot, ["fetch", remote, config.baseBranch, "--quiet"], {
      allowFailure: true,
    });
  }
  const hasRemoteRef = refExists(primaryRoot, remoteRef);
  if (fetchResult && !fetchResult.ok) {
    const detail = sanitizeProcessOutput(
      fetchResult.stderr.trim() || fetchResult.stdout.trim(),
      300,
    );
    warnings.push(
      `unable to fetch ${remoteBranch}${detail ? ` (${detail})` : ""}; using ${hasRemoteRef ? `possibly stale ${remoteBranch}` : `local ${config.baseBranch}`}`,
    );
  } else if (fetchResult?.ok && !hasRemoteRef) {
    warnings.push(`${remoteBranch} was not found after fetch; using local ${config.baseBranch}`);
  }
  const ref = hasRemoteRef ? remoteBranch : config.baseBranch;
  const exists = hasRemoteRef || refExists(primaryRoot, `refs/heads/${config.baseBranch}`);
  return {
    ref,
    exists,
    warnings,
  };
}

export function gitHead(cwd: string): string | undefined {
  const head = runGit(cwd, ["rev-parse", "HEAD"], { allowFailure: true }).stdout.trim();
  return head || undefined;
}

export function preferredBaseRef(primaryRoot: string, config: FactoryConfig): string {
  return refExists(primaryRoot, `refs/remotes/${config.provider.remote}/${config.baseBranch}`)
    ? `${config.provider.remote}/${config.baseBranch}`
    : config.baseBranch;
}
