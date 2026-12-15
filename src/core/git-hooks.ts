import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import { runGit } from "./git.js";

function comparablePath(target: string): string {
  let resolved = path.resolve(target);
  const missing: string[] = [];
  let existing = resolved;
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    resolved = path.join(realpathSync.native(existing), ...missing);
  } catch {
    // Use the lexical path when it cannot be resolved.
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolvePossiblyDanglingSymlink(target: string): string {
  const stat = (() => {
    try {
      return lstatSync(target);
    } catch {
      return null;
    }
  })();
  if (stat?.isSymbolicLink()) {
    const resolved = path.resolve(path.dirname(target), readlinkSync(target));
    if (existsSync(resolved)) return comparablePath(resolved);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
  return comparablePath(target);
}

function isSameOrInside(root: string, target: string): boolean {
  const normalizedRoot = comparablePath(root);
  const normalizedTarget = comparablePath(target);
  return (
    normalizedTarget === normalizedRoot || normalizedTarget.startsWith(normalizedRoot + path.sep)
  );
}

function isCheckoutControlled(root: string, target: string, gitDir: string): boolean {
  return isSameOrInside(root, target) && !isSameOrInside(gitDir, target);
}

function gitAbsolutePath(cwd: string, gitPathArgs: string[]): string | null {
  const result = runGit(cwd, ["rev-parse", "--path-format=absolute", ...gitPathArgs], {
    allowFailure: true,
  });
  if (!result.ok) return null;
  const value = result.stdout.trim();
  return value ? path.normalize(value) : null;
}

function symlinkedHookProblem(
  hooksPath: string,
  primaryRoot: string,
  worktreeDir: string,
  gitDir: string,
): string | null {
  let entries;
  try {
    entries = readdirSync(hooksPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const hookPath = path.join(hooksPath, entry.name);
    let target: string;
    try {
      target = path.resolve(path.dirname(hookPath), readlinkSync(hookPath));
    } catch {
      continue;
    }
    if (isCheckoutControlled(primaryRoot, target, gitDir) || isSameOrInside(worktreeDir, target)) {
      return `git hook ${entry.name} is a symlink into repository-controlled content; checkout-controlled hooks are unsafe for PR worktrees`;
    }
  }
  return null;
}

export function hooksPathSafetyProblem(primaryRoot: string, worktreeDir: string): string | null {
  const configured = runGit(primaryRoot, ["config", "--get", "core.hooksPath"], {
    allowFailure: true,
  }).stdout.trim();
  if (configured && !path.isAbsolute(configured)) {
    return `core.hooksPath is relative (${configured}); relative hook paths are checkout-controlled and are unsafe for PR worktrees`;
  }

  const gitDir = gitAbsolutePath(primaryRoot, ["--git-dir"]);
  const configuredHooksPath = gitAbsolutePath(primaryRoot, ["--git-path", "hooks"]);
  if (!gitDir || !configuredHooksPath) {
    return "unable to determine the effective git hooks path; refusing PR worktree creation";
  }
  const hooksPath = resolvePossiblyDanglingSymlink(configuredHooksPath);

  if (
    !isSameOrInside(gitDir, hooksPath) &&
    (isCheckoutControlled(primaryRoot, hooksPath, gitDir) || isSameOrInside(worktreeDir, hooksPath))
  ) {
    const location = configured ? `core.hooksPath (${configured})` : "the default hooks path";
    return `${location} resolves inside repository-controlled content (${hooksPath}); checkout-controlled hooks are unsafe for PR worktrees`;
  }

  return symlinkedHookProblem(hooksPath, primaryRoot, worktreeDir, gitDir);
}

export function assertSafeHooksPathForPr(primaryRoot: string, worktreeDir: string): void {
  const problem = hooksPathSafetyProblem(primaryRoot, worktreeDir);
  if (problem) {
    throw new Error(
      `${problem}\nUse the default .git/hooks directory or an absolute hooks path outside repository-controlled content before creating PR worktrees.`,
    );
  }
}
