import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { type FactoryConfig } from "./config.js";
import { listWorktrees, runGit } from "./git.js";
import { withFactoryLock } from "./lock.js";
import { findRegisteredWorktree, realPathSafe, repoContext } from "./worktree-target.js";
import { PruneWorktreesResult } from "./worktree-types.js";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function factoryNamePattern(template: string, repoName: string): RegExp {
  const escaped = escapeRegExp(template)
    .replaceAll(escapeRegExp("{repo}"), () => escapeRegExp(repoName))
    .replaceAll(escapeRegExp("{number}"), "\\d+");
  return new RegExp(`^${escaped}$`);
}

function factoryOwnedWorktreePath(
  candidate: string,
  primaryRoot: string,
  config: FactoryConfig,
): boolean {
  const parentDir = path.resolve(primaryRoot, config.layout.worktreeParent);
  if (realPathSafe(path.dirname(path.resolve(candidate))) !== realPathSafe(parentDir)) return false;
  const base = path.basename(candidate);
  const repoName = path.basename(primaryRoot);
  return (
    factoryNamePattern(config.layout.issueName, repoName).test(base) ||
    factoryNamePattern(config.layout.prName, repoName).test(base)
  );
}

function pruneWorktreesInternal(cwd: string): PruneWorktreesResult {
  const { primaryRoot, config } = repoContext(cwd);
  const candidates = listWorktrees(primaryRoot).filter(
    (worktree) =>
      realPathSafe(worktree.path) !== realPathSafe(primaryRoot) &&
      factoryOwnedWorktreePath(worktree.path, primaryRoot, config) &&
      !existsSync(worktree.path),
  );
  const result: PruneWorktreesResult = { status: "unchanged", actions: [], paths: [] };
  for (const candidate of candidates) {
    runGit(primaryRoot, ["worktree", "remove", "--force", candidate.path], { allowFailure: true });
    if (!findRegisteredWorktree(primaryRoot, candidate.path)) {
      result.paths.push(candidate.path);
      result.actions.push(`removed stale worktree registration: ${candidate.path}`);
    }
  }
  const stateDir = path.join(primaryRoot, ".factory", "worktree-state");
  if (existsSync(stateDir)) {
    for (const file of readdirSync(stateDir)) {
      if (!file.endsWith(".json")) continue;
      const absolute = path.join(stateDir, file);
      try {
        const parsed = JSON.parse(readFileSync(absolute, "utf8")) as { path?: unknown };
        if (
          typeof parsed.path === "string" &&
          factoryOwnedWorktreePath(parsed.path, primaryRoot, config) &&
          !existsSync(parsed.path) &&
          !findRegisteredWorktree(primaryRoot, parsed.path)
        ) {
          rmSync(absolute, { force: true });
          result.actions.push(`removed orphaned preparation state: ${parsed.path}`);
        }
      } catch {
        rmSync(absolute, { force: true });
        result.actions.push(`removed unreadable preparation state file: ${file}`);
      }
    }
  }
  if (result.actions.length > 0) result.status = "pruned";
  return result;
}

export function pruneFactoryWorktrees(cwd: string): PruneWorktreesResult {
  const { primaryRoot } = repoContext(cwd);
  return withFactoryLock(primaryRoot, "mutation", () => pruneWorktreesInternal(cwd));
}
