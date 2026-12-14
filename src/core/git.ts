import { execFileSync } from "node:child_process";
import path from "node:path";

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  options: { allowFailure?: boolean; input?: string } = {},
): CommandResult {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      input: options.input,
      stdio: ["pipe", "pipe", "pipe"],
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
      const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`;
      throw new Error(`${command} ${args.join(" ")} failed in ${cwd}: ${detail}`, { cause: error });
    }
    return result;
  }
}

export function runGit(
  cwd: string,
  args: string[],
  options: { allowFailure?: boolean } = {},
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

export function getPrimaryCheckoutRoot(cwd: string): string {
  return path.dirname(getGitCommonDir(cwd));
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
}

export function listWorktrees(cwd: string): WorktreeInfo[] {
  const result = runGit(cwd, ["worktree", "list", "--porcelain"]);
  const entries: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> | null = null;
  const flush = (): void => {
    if (current?.path) {
      entries.push({
        path: path.normalize(current.path),
        ...(current.head ? { head: current.head } : {}),
        ...(current.branch ? { branch: current.branch } : {}),
        detached: current.detached ?? false,
      });
    }
    current = null;
  };
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length), detached: false };
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice(5);
    } else if (current && line.startsWith("branch ")) {
      current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    } else if (current && line === "detached") {
      current.detached = true;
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
