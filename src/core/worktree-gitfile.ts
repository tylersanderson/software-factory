import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { FactoryError } from "./errors.js";

export function readWorktreeGitFile(worktreeDir: string): Buffer {
  const gitFile = path.join(worktreeDir, ".git");
  let stat;
  try {
    stat = lstatSync(gitFile);
  } catch {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `linked worktree metadata file is missing: ${gitFile}`,
    );
  }
  if (!stat.isFile()) {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `linked worktree metadata path is not a regular file: ${gitFile}`,
    );
  }
  return readFileSync(gitFile);
}

export function worktreeGitFileMatches(worktreeDir: string, expected: Buffer): boolean {
  try {
    return readWorktreeGitFile(worktreeDir).equals(expected);
  } catch {
    return false;
  }
}
