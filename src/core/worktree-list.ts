import { existsSync } from "node:fs";
import path from "node:path";
import { listWorktrees, runGit } from "./git.js";
import { resolveFactoryPort } from "./ports.js";
import { factoryWorktreeParent, parseFactoryWorktreeName } from "./worktree-paths.js";
import { readWorktreeState } from "./worktree-state.js";
import { realPathSafe, repoContext } from "./worktree-target.js";
import type { WorktreeKind } from "./worktree-types.js";

export interface WorktreeListEntry {
  kind: WorktreeKind;
  number: number;
  path: string;
  branch?: string;
  head?: string;
  port: number;
  exists: boolean;
  dirty: boolean;
  locked: boolean;
  prunable: boolean;
  preparation: "complete" | "incomplete" | "unrecorded";
}

export interface WorktreeListResult {
  worktrees: WorktreeListEntry[];
}

export function listFactoryWorktrees(cwd: string): WorktreeListResult {
  const { primaryRoot, config } = repoContext(cwd);
  const parent = factoryWorktreeParent(primaryRoot, config);
  const repoName = path.basename(primaryRoot);
  const entries: WorktreeListEntry[] = [];
  for (const worktree of listWorktrees(primaryRoot)) {
    if (realPathSafe(worktree.path) === realPathSafe(primaryRoot)) continue;
    if (realPathSafe(path.dirname(path.resolve(worktree.path))) !== parent) continue;
    const base = path.basename(worktree.path);
    let kind: WorktreeKind | null = null;
    let number: number | null = null;
    const issueNumber = parseFactoryWorktreeName(config.layout.issueName, repoName, base);
    const prNumber = parseFactoryWorktreeName(config.layout.prName, repoName, base);
    if (prNumber !== null) {
      kind = "pr";
      number = prNumber;
    } else if (issueNumber !== null) {
      kind = "issue";
      number = issueNumber;
    }
    if (kind === null || number === null) continue;
    const exists = existsSync(worktree.path);
    const preparation = readWorktreeState(primaryRoot, worktree.path);
    let dirty = false;
    if (exists) {
      dirty = Boolean(
        runGit(worktree.path, ["status", "--porcelain=v1"], { allowFailure: true }).stdout.trim(),
      );
    }
    entries.push({
      kind,
      number,
      path: worktree.path,
      ...(worktree.branch ? { branch: worktree.branch } : {}),
      ...(worktree.head ? { head: worktree.head } : {}),
      port: resolveFactoryPort(kind, number, config.ports),
      exists,
      dirty,
      locked: worktree.locked,
      prunable: worktree.prunable,
      preparation: !preparation
        ? "unrecorded"
        : preparation.copyComplete && preparation.setupComplete
          ? "complete"
          : "incomplete",
    });
  }
  entries.sort((left, right) =>
    left.kind === right.kind ? left.number - right.number : left.kind === "issue" ? -1 : 1,
  );
  return { worktrees: entries };
}
