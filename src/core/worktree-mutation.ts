import { FactoryError } from "./errors.js";
import { runCommand } from "./git.js";
import { sanitizeProcessOutput } from "./output-safety.js";

/**
 * Fingerprint of every tracked modification and non-ignored untracked file in
 * a worktree. Ignored paths (dependency directories, build caches) are
 * intentionally invisible: `git status --porcelain` never lists them, which
 * is what allows in-place dependency installation inside PR worktrees while
 * still detecting mutations that could smuggle code into later host-side
 * operations.
 *
 * The snapshot is the raw `-z` porcelain output. Output ordering is stable
 * (git sorts entries), so string equality is a valid mutation comparison.
 */
export function worktreeStatusSnapshot(worktreeDir: string): string {
  return runCommand("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], worktreeDir)
    .stdout;
}

/**
 * All paths changed relative to the configured base ref, including committed
 * branch deltas and the current non-ignored working-tree delta. Paths are
 * data only; callers must never interpolate them into shell commands.
 */
export function changedWorktreePathsSinceBase(worktreeDir: string, baseRef: string): string[] {
  const baseExists = runCommand(
    "git",
    ["rev-parse", "--verify", `${baseRef}^{commit}`],
    worktreeDir,
    { allowFailure: true },
  );
  if (!baseExists.ok) {
    throw new FactoryError(
      "GIT_OPERATION_FAILED",
      `unable to resolve configured base ref '${baseRef}' in ${worktreeDir}; path-scope coverage cannot be determined safely`,
    );
  }
  const mergeBase = runCommand("git", ["merge-base", "HEAD", baseRef], worktreeDir, {
    allowFailure: true,
  }).stdout.trim();
  const diffStart = mergeBase || baseRef;
  const diff = runCommand("git", ["diff", "--name-only", "-z", diffStart, "HEAD"], worktreeDir, {
    allowFailure: true,
  });
  if (!diff.ok) {
    const detail = sanitizeProcessOutput(diff.stderr.trim() || diff.stdout.trim(), 300);
    throw new FactoryError(
      "GIT_OPERATION_FAILED",
      `unable to determine committed paths changed since '${baseRef}' in ${worktreeDir}${detail ? `: ${detail}` : ""}`,
    );
  }
  const committedPaths = diff.stdout.split("\0").filter((part) => part.length > 0);
  return [...committedPaths, ...changedWorktreePaths(worktreeDir)];
}

/**
 * Paths changed in a worktree according to the same non-ignored git status
 * evidence used for mutation detection. Rename/copy entries contribute both
 * endpoints so scope selection remains tied to the complete delta.
 */
export function changedWorktreePaths(worktreeDir: string): string[] {
  const snapshot = worktreeStatusSnapshot(worktreeDir);
  const paths: string[] = [];
  const parts = snapshot.split("\0").filter((part) => part.length > 0);
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const status = part.slice(0, 2);
    paths.push(part.slice(3));
    if ((status.includes("R") || status.includes("C")) && index + 1 < parts.length) {
      index++;
      paths.push(parts[index]!);
    }
  }
  return paths;
}

function parsePorcelainEntries(snapshot: string): string[] {
  const entries: string[] = [];
  const parts = snapshot.split("\0").filter((part) => part.length > 0);
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const status = part.slice(0, 2);
    const filePath = part.slice(3);
    // Rename/copy entries in -z format carry the source path as a separate
    // following NUL-separated field; consume it so it is not misread as its
    // own entry.
    if (status.includes("R") || status.includes("C")) index++;
    entries.push(`${status} ${filePath}`);
  }
  return entries;
}

/**
 * Bounded human-readable description of the delta between two snapshots, for
 * inclusion in failure messages. Returns an empty string when the snapshots
 * are identical.
 */
export function describeStatusDelta(before: string, after: string, maxEntries = 10): string {
  if (before === after) return "";
  const beforeEntries = new Set(parsePorcelainEntries(before));
  const afterEntries = new Set(parsePorcelainEntries(after));
  const added = [...afterEntries].filter((entry) => !beforeEntries.has(entry));
  const removed = [...beforeEntries].filter((entry) => !afterEntries.has(entry));
  const lines = [...added.map((entry) => `+ ${entry}`), ...removed.map((entry) => `- ${entry}`)];
  const shown = lines.slice(0, maxEntries);
  if (lines.length > maxEntries) shown.push(`… and ${lines.length - maxEntries} more`);
  return shown.join("; ");
}
