import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { sanitizeProcessOutput } from "./output-safety.js";
import { FactoryError } from "./errors.js";

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

export interface CommandOptions {
  allowFailure?: boolean;
  input?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  options: CommandOptions = {},
): CommandResult {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      input: options.input,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: options.timeoutMs ?? 120_000,
      env: options.env,
    });
    return { ok: true, stdout, stderr: "", status: 0 };
  } catch (error) {
    const err = error as { stdout?: string | Buffer; stderr?: string | Buffer; status?: number };
    const result = {
      ok: false,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
      status: typeof err.status === "number" ? err.status : null,
    };
    if (!options.allowFailure) {
      const errorCode = (error as { code?: string }).code;
      if (errorCode === "ENOENT") {
        throw new FactoryError(
          "EXTERNAL_TOOL_MISSING",
          `${command} could not be started; confirm that the executable is installed on PATH and that working directory exists: ${cwd}`,
          { cause: error },
        );
      }
      const timedOut = errorCode === "ETIMEDOUT";
      const rawDetail =
        result.stderr.trim() ||
        result.stdout.trim() ||
        (timedOut
          ? `timed out after ${options.timeoutMs ?? 120_000}ms`
          : error instanceof Error
            ? error.message
            : `exit ${result.status}`);
      const detail = sanitizeProcessOutput(rawDetail);
      throw new Error(`${command} ${args.join(" ")} failed in ${cwd}: ${detail}`, { cause: error });
    }
    return result;
  }
}

export function runGit(
  cwd: string,
  args: string[],
  options: Omit<CommandOptions, "input"> = {},
): CommandResult {
  return runCommand("git", args, cwd, options);
}

export function isGitRepository(cwd: string): boolean {
  return runGit(cwd, ["rev-parse", "--is-inside-work-tree"], { allowFailure: true }).ok;
}

export function getRepositoryRoot(cwd: string): string | null {
  const result = runGit(cwd, ["rev-parse", "--show-toplevel"], { allowFailure: true });
  if (!result.ok) return null;
  const root = result.stdout.trim();
  return root ? path.normalize(root) : null;
}

export function getCurrentBranch(cwd: string): string {
  return runGit(cwd, ["branch", "--show-current"], { allowFailure: true }).stdout.trim();
}

export function getGitCommonDir(cwd: string): string {
  const raw = runGit(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).stdout.trim();
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw);
}

function comparablePath(target: string): string {
  let resolved = path.resolve(target);
  try {
    if (existsSync(resolved)) resolved = realpathSync.native(resolved);
  } catch {
    // Use the lexical path when it cannot be resolved.
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function checkoutSharesCommonDir(checkoutRoot: string, commonDir: string): boolean {
  const result = runGit(checkoutRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    allowFailure: true,
  });
  if (!result.ok) return false;
  const raw = result.stdout.trim();
  const resolved = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(checkoutRoot, raw);
  return comparablePath(resolved) === comparablePath(commonDir);
}

export function getPrimaryCheckoutRoot(cwd: string): string {
  const currentRoot = getRepositoryRoot(cwd);
  if (!currentRoot) {
    throw new Error(`not inside a git repository: ${cwd}`);
  }
  if (!isLinkedWorktree(cwd)) return currentRoot;

  const result = runGit(cwd, ["worktree", "list", "--porcelain", "-z"], { allowFailure: true });
  const firstEntry = result.stdout.split("\0").find((line) => line.startsWith("worktree "));
  const root = firstEntry?.slice("worktree ".length);
  const commonDir = getGitCommonDir(cwd);
  if (
    root &&
    comparablePath(root) !== comparablePath(commonDir) &&
    checkoutSharesCommonDir(root, commonDir)
  ) {
    return path.normalize(root);
  }

  const coreWorktree = runGit(cwd, ["config", "--get", "core.worktree"], {
    allowFailure: true,
  }).stdout.trim();
  if (coreWorktree) {
    const candidate = path.normalize(
      path.isAbsolute(coreWorktree) ? coreWorktree : path.resolve(commonDir, coreWorktree),
    );
    if (checkoutSharesCommonDir(candidate, commonDir)) return candidate;
  }
  throw new Error(
    `unsupported git directory layout; unable to determine primary checkout root for linked worktree ${cwd}`,
  );
}

export function isLinkedWorktree(cwd: string): boolean {
  const gitDirResult = runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"], {
    allowFailure: true,
  });
  if (!gitDirResult.ok) return false;
  const gitDir = path.isAbsolute(gitDirResult.stdout.trim())
    ? path.normalize(gitDirResult.stdout.trim())
    : path.resolve(cwd, gitDirResult.stdout.trim());
  return gitDir !== getGitCommonDir(cwd);
}

export interface WorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  detached: boolean;
  locked: boolean;
  lockedReason?: string;
  prunable: boolean;
  prunableReason?: string;
}

export function listWorktrees(cwd: string): WorktreeInfo[] {
  const result = runGit(cwd, ["worktree", "list", "--porcelain", "-z"]);
  const entries: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> | null = null;
  const flush = (): void => {
    if (current?.path) {
      entries.push({
        path: path.normalize(current.path),
        ...(current.head ? { head: current.head } : {}),
        ...(current.branch ? { branch: current.branch } : {}),
        detached: current.detached ?? false,
        locked: current.locked ?? false,
        ...(current.lockedReason ? { lockedReason: current.lockedReason } : {}),
        prunable: current.prunable ?? false,
        ...(current.prunableReason ? { prunableReason: current.prunableReason } : {}),
      });
    }
    current = null;
  };
  for (const line of result.stdout.split("\0")) {
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length), detached: false };
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice(5);
    } else if (current && line.startsWith("branch ")) {
      current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    } else if (current && line === "detached") {
      current.detached = true;
    } else if (current && line.startsWith("locked")) {
      current.locked = true;
      const reason = line.slice("locked".length).trim();
      if (reason) current.lockedReason = reason;
    } else if (current && line.startsWith("prunable")) {
      current.prunable = true;
      const reason = line.slice("prunable".length).trim();
      if (reason) current.prunableReason = reason;
    }
  }
  flush();
  return entries;
}

export function resolveInside(root: string, relativePath: string): string {
  const resolved = path.resolve(root, relativePath);
  const normalizedRoot = path.resolve(root);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error(`Path escapes project root: ${relativePath}`);
  }
  return resolved;
}
