import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { sanitizeProcessOutput } from "./output-safety.js";
import { FactoryError } from "./errors.js";
import { normalizeGitPathOutput, resolveGitPathOutput } from "./platform-path.js";
import { resolveWindowsExecutable } from "./windows-executable.js";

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

// Git repository-directing and config-injection environment variables (GIT_DIR,
// GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_CONFIG_PARAMETERS,
// GIT_CONFIG_COUNT/KEY/VALUE, GIT_SSH_COMMAND, and others) override path
// discovery and can redirect or weaponize every git child process. Factory git
// operations must not inherit them from an agent-controlled shell. Callers that
// intentionally need git config injection (the hook-isolation override) pass an
// explicit env built on this sanitized base.
export function sanitizeGitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase().startsWith("GIT_")) continue;
    clean[key] = value;
  }
  return clean;
}

function hasExecutablePathSeparator(executable: string): boolean {
  return (
    executable.includes("/") ||
    executable.includes("\\") ||
    /^[A-Za-z]:/.test(executable) ||
    executable.startsWith("\\\\")
  );
}

export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  options: CommandOptions = {},
): CommandResult {
  const env = options.env ?? sanitizeGitEnvironment(process.env);
  let executable = command;
  if (process.platform === "win32" && !hasExecutablePathSeparator(command)) {
    // Windows CreateProcess searches the calling process working directory
    // before PATH for bare command names. Internal callers often use a
    // repository or PR worktree as cwd, so resolve trusted bare tools through
    // PATH/PATHEXT explicitly rather than letting untrusted checkout contents
    // supply git.exe, gh.exe, docker.exe, or a package-manager shim.
    const resolution = resolveWindowsExecutable(command, path.parse(cwd).root, env);
    if (!resolution) {
      if (options.allowFailure) return { ok: false, stdout: "", stderr: "", status: null };
      throw new FactoryError(
        "EXTERNAL_TOOL_MISSING",
        `${command} could not be started; confirm that the executable is installed on PATH and that working directory exists: ${cwd}`,
      );
    }
    executable = resolution.executable;
  }
  try {
    const stdout = execFileSync(executable, args, {
      cwd,
      encoding: "utf8",
      input: options.input,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: options.timeoutMs ?? 120_000,
      env,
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
      const failureCode =
        command === "git"
          ? "GIT_OPERATION_FAILED"
          : command === "gh"
            ? "GITHUB_API_ERROR"
            : "COMMAND_FAILED";
      throw new FactoryError(
        failureCode,
        `${command} ${args.join(" ")} failed in ${cwd}: ${detail}`,
        {
          cause: error,
        },
      );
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
  return root ? normalizeGitPathOutput(root) : null;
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
  return resolveGitPathOutput(cwd, raw);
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
  const resolved = resolveGitPathOutput(checkoutRoot, raw);
  return comparablePath(resolved) === comparablePath(commonDir);
}

export function getPrimaryCheckoutRoot(cwd: string): string {
  const currentRoot = getRepositoryRoot(cwd);
  if (!currentRoot) {
    throw new FactoryError("GIT_OPERATION_FAILED", `not inside a git repository: ${cwd}`);
  }
  if (!isLinkedWorktree(cwd)) return currentRoot;

  const root = listWorktrees(cwd)[0]?.path;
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
    const candidate = resolveGitPathOutput(commonDir, coreWorktree);
    if (checkoutSharesCommonDir(candidate, commonDir)) return candidate;
  }
  throw new FactoryError(
    "GIT_OPERATION_FAILED",
    `unsupported git directory layout; unable to determine primary checkout root for linked worktree ${cwd}`,
  );
}

export function isLinkedWorktree(cwd: string): boolean {
  const gitDirResult = runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"], {
    allowFailure: true,
  });
  if (!gitDirResult.ok) return false;
  const gitDir = resolveGitPathOutput(cwd, gitDirResult.stdout.trim());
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

export function isUnsupportedWorktreeListZFailure(result: CommandResult): boolean {
  if (result.status !== 129) return false;
  const output = `${result.stdout}\n${result.stderr}`;
  return /unknown option [`']?z|usage: git worktree list/i.test(output);
}

function unsupportedGitVersionError(cwd: string, detail?: string): FactoryError {
  const suffix = detail ? ` Git reported: ${sanitizeProcessOutput(detail)}` : "";
  return new FactoryError(
    "GIT_VERSION_UNSUPPORTED",
    `git 2.36 or newer is required for 'git worktree list --porcelain -z' in ${cwd}. Upgrade git before using sfactory worktree operations.${suffix}`,
  );
}

export function assertWorktreeListPorcelainZOutput(stdout: string, cwd: string): void {
  // A newline-only porcelain stream means -z was ignored or emulated
  // incorrectly. Treat that as the same minimum-version failure rather than
  // silently parsing paths that contain newlines incorrectly.
  if (!stdout.includes("\0")) {
    throw unsupportedGitVersionError(cwd);
  }
}

function runGitWorktreeListPorcelainZ(cwd: string): string {
  const args = ["worktree", "list", "--porcelain", "-z"];
  const result = runGit(cwd, args, { allowFailure: true });
  if (!result.ok) {
    if (isUnsupportedWorktreeListZFailure(result)) {
      throw unsupportedGitVersionError(cwd, result.stderr || result.stdout);
    }
    const detail = sanitizeProcessOutput(result.stderr.trim() || result.stdout.trim());
    throw new FactoryError(
      "GIT_OPERATION_FAILED",
      `git ${args.join(" ")} failed in ${cwd}: ${detail || `exit ${result.status ?? "unknown"}`}`,
    );
  }
  assertWorktreeListPorcelainZOutput(result.stdout, cwd);
  return result.stdout;
}

export function listWorktrees(cwd: string): WorktreeInfo[] {
  const output = runGitWorktreeListPorcelainZ(cwd);
  const entries: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> | null = null;
  const flush = (): void => {
    if (current?.path) {
      entries.push({
        path: normalizeGitPathOutput(current.path),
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
  for (const line of output.split("\0")) {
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
    throw new FactoryError("INVALID_INPUT", `Path escapes project root: ${relativePath}`);
  }
  return resolved;
}
