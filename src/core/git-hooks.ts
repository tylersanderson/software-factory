import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { FactoryError } from "./errors.js";
import path from "node:path";
import { listWorktrees, runGit } from "./git.js";
import { normalizeGitPathOutput } from "./platform-path.js";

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

function uniquePaths(targets: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const target of targets) {
    const comparable = comparablePath(target);
    if (seen.has(comparable)) continue;
    seen.add(comparable);
    result.push(target);
  }
  return result;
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

function isCheckoutControlled(root: string, target: string, metadataDirs: string[]): boolean {
  return (
    isSameOrInside(root, target) &&
    !metadataDirs.some((metadataDir) => isSameOrInside(metadataDir, target))
  );
}

function isControlledByAnyCheckout(
  checkoutRoots: string[],
  target: string,
  metadataDirs: string[],
): boolean {
  return checkoutRoots.some((root) => isCheckoutControlled(root, target, metadataDirs));
}

function gitAbsolutePath(cwd: string, gitPathArgs: string[]): string | null {
  const result = runGit(cwd, ["rev-parse", "--path-format=absolute", ...gitPathArgs], {
    allowFailure: true,
  });
  if (!result.ok) return null;
  const value = result.stdout.trim();
  return value ? normalizeGitPathOutput(value) : null;
}

function repositoryCheckoutRoots(primaryRoot: string, worktreeDir: string): string[] | null {
  let listed;
  try {
    listed = listWorktrees(primaryRoot);
  } catch {
    return null;
  }
  return uniquePaths([primaryRoot, worktreeDir, ...listed.map((worktree) => worktree.path)]);
}

function symlinkedHookProblem(
  hooksPath: string,
  checkoutRoots: string[],
  metadataDirs: string[],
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
    if (isControlledByAnyCheckout(checkoutRoots, target, metadataDirs)) {
      return `git hook ${entry.name} is a symlink into repository-controlled content; checkout-controlled hooks are unsafe for PR worktrees`;
    }
  }
  return null;
}

export function hooksPathSafetyProblem(
  primaryRoot: string,
  worktreeDir: string,
  configCwd = primaryRoot,
): string | null {
  const checkoutRoots = repositoryCheckoutRoots(primaryRoot, worktreeDir);
  if (!checkoutRoots) {
    return "unable to enumerate repository worktrees; refusing PR worktree creation";
  }

  const configured = runGit(configCwd, ["config", "--get", "core.hooksPath"], {
    allowFailure: true,
  }).stdout.trim();
  if (configured && !path.isAbsolute(configured)) {
    return `core.hooksPath is relative (${configured}); relative hook paths are checkout-controlled and are unsafe for PR worktrees`;
  }

  const gitDir = gitAbsolutePath(configCwd, ["--git-dir"]);
  const commonGitDir = gitAbsolutePath(configCwd, ["--git-common-dir"]);
  const configuredHooksPath = gitAbsolutePath(configCwd, ["--git-path", "hooks"]);
  if (!gitDir || !commonGitDir || !configuredHooksPath) {
    return "unable to determine the effective git hooks path; refusing PR worktree creation";
  }
  const metadataDirs = uniquePaths([gitDir, commonGitDir]);
  const hooksPath = resolvePossiblyDanglingSymlink(configuredHooksPath);

  if (isControlledByAnyCheckout(checkoutRoots, hooksPath, metadataDirs)) {
    const location = configured ? `core.hooksPath (${configured})` : "the default hooks path";
    return `${location} resolves inside repository-controlled content (${hooksPath}); checkout-controlled hooks are unsafe for PR worktrees`;
  }

  return symlinkedHookProblem(hooksPath, checkoutRoots, metadataDirs);
}

export function assertSafeHooksPathForPr(
  primaryRoot: string,
  worktreeDir: string,
  configCwd = primaryRoot,
): void {
  const problem = hooksPathSafetyProblem(primaryRoot, worktreeDir, configCwd);
  if (problem) {
    throw new FactoryError(
      "CONTROL_PLANE_REFUSED",
      `${problem}\nUse the default .git/hooks directory or an absolute hooks path outside repository-controlled content before creating PR worktrees.`,
    );
  }
}
