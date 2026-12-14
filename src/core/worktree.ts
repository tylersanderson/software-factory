import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig, type FactoryConfig } from "./config.js";
import {
  getCurrentBranch,
  getPrimaryCheckoutRoot,
  isLinkedWorktree,
  listWorktrees,
  resolveInside,
  runCommand,
  runGit,
} from "./git.js";
import {
  branchTypeFromLabels,
  issueBranchName,
  issueWorktreeName,
  prWorktreeName,
  slugify,
} from "./slug.js";
import { resolveFactoryPort } from "./ports.js";
import { shouldRunPrSetup } from "./trust.js";

export interface SetupResult {
  status: "ran" | "skipped";
  reason?: string;
  commands: string[];
}

export interface WorktreeResult {
  status: "created" | "reused" | "removed";
  kind: "issue" | "pr";
  number: number;
  path: string;
  branch?: string;
  port: number;
  setup?: SetupResult;
}

function assertPositiveNumber(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`${label} must be numeric (got '${value}')`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new Error(`${label} must be a positive integer`);
  return parsed;
}

function repoContext(cwd: string): {
  primaryRoot: string;
  parentDir: string;
  repoName: string;
  config: FactoryConfig;
} {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  return {
    primaryRoot,
    parentDir: path.dirname(primaryRoot),
    repoName: path.basename(primaryRoot),
    config: loadConfig(primaryRoot),
  };
}

function realPathSafe(target: string): string {
  try {
    return path.normalize(realpathSync(target));
  } catch {
    return path.normalize(target);
  }
}

function isManagedLinkedWorktree(dir: string, primaryRoot: string): boolean {
  if (!existsSync(dir)) return false;
  if (!isLinkedWorktree(dir)) return false;
  const top = runGit(dir, ["rev-parse", "--show-toplevel"], { allowFailure: true }).stdout.trim();
  if (!top) return false;
  return (
    realPathSafe(top) === realPathSafe(dir) &&
    realPathSafe(getPrimaryCheckoutRoot(dir)) === realPathSafe(primaryRoot)
  );
}

function findWorktreeForBranch(primaryRoot: string, branch: string): string | undefined {
  return listWorktrees(primaryRoot).find((worktree) => worktree.branch === branch)?.path;
}

function refExists(cwd: string, ref: string): boolean {
  return runGit(cwd, ["show-ref", "--verify", "--quiet", ref], { allowFailure: true }).ok;
}

function baseRef(primaryRoot: string, config: FactoryConfig): string {
  runGit(primaryRoot, ["fetch", "origin", config.baseBranch, "--quiet"], { allowFailure: true });
  const remoteRef = `refs/remotes/origin/${config.baseBranch}`;
  if (refExists(primaryRoot, remoteRef)) return `origin/${config.baseBranch}`;
  return config.baseBranch;
}

function assertNoSymlinkComponents(root: string, relativePath: string): void {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`refusing to use symlinked path component: ${relativePath}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
}

function copyConfiguredFiles(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
): string[] {
  const copied: string[] = [];
  for (const entry of config.worktree.copyFiles) {
    const source = resolveInside(primaryRoot, entry.from);
    const destination = resolveInside(worktreeDir, entry.to);
    assertNoSymlinkComponents(primaryRoot, entry.from);
    assertNoSymlinkComponents(worktreeDir, entry.to);
    if (!existsSync(source)) continue;
    if (entry.ifMissing !== false && existsSync(destination)) continue;
    if (lstatSync(source).isSymbolicLink())
      throw new Error(`refusing to copy symlinked source ${entry.from}`);
    try {
      if (lstatSync(destination).isSymbolicLink()) {
        throw new Error(`refusing to overwrite symlinked destination ${entry.to}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = path.dirname(destination);
    mkdirSync(parent, { recursive: true });
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) {
      throw new Error(`refusing to copy through symlinked directory ${path.dirname(entry.to)}`);
    }
    copyFileSync(source, destination);
    copied.push(`${entry.from} -> ${entry.to}`);
  }
  return copied;
}

function shouldRunSetupCommand(
  worktreeDir: string,
  command: { command: string; ifFileExists?: string; ifMissing?: string },
): boolean {
  if (command.ifFileExists && !existsSync(resolveInside(worktreeDir, command.ifFileExists)))
    return false;
  if (command.ifMissing && existsSync(resolveInside(worktreeDir, command.ifMissing))) return false;
  return true;
}

function runConfiguredSetup(
  worktreeDir: string,
  config: FactoryConfig,
  enabled: boolean,
  disabledReason: string,
): SetupResult {
  if (!enabled) return { status: "skipped", reason: disabledReason, commands: [] };
  const commands: string[] = [];
  for (const setup of config.worktree.setupCommands) {
    if (!shouldRunSetupCommand(worktreeDir, setup)) continue;
    const result = spawnSync(setup.command, {
      cwd: worktreeDir,
      shell: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.status !== 0) {
      throw new Error(
        `setup command failed in ${worktreeDir}: ${setup.command}\n${result.stderr || result.stdout || ""}`,
      );
    }
    commands.push(setup.command);
  }
  return {
    status: commands.length > 0 ? "ran" : "skipped",
    reason: commands.length > 0 ? undefined : "no matching setup commands",
    commands,
  };
}

function prepareWorktree(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
  setupEnabled = true,
  setupDisabledReason = "setup disabled",
): SetupResult {
  copyConfiguredFiles(primaryRoot, worktreeDir, config);
  return runConfiguredSetup(worktreeDir, config, setupEnabled, setupDisabledReason);
}

interface IssueMetadata {
  title?: string;
  labels: string[];
}

function getIssueMetadata(primaryRoot: string, issueNumber: number): IssueMetadata {
  const result = runCommand(
    "gh",
    ["issue", "view", String(issueNumber), "--json", "title,labels"],
    primaryRoot,
    { allowFailure: true },
  );
  if (!result.ok || !result.stdout.trim()) return { labels: [] };
  try {
    const parsed = JSON.parse(result.stdout) as { title?: string; labels?: { name?: string }[] };
    return {
      ...(parsed.title ? { title: parsed.title } : {}),
      labels: (parsed.labels ?? []).map((label) => label.name ?? "").filter(Boolean),
    };
  } catch {
    return { labels: [] };
  }
}

export function createIssueWorktree(
  cwd: string,
  issueInput: string,
  slugInput?: string,
  prefixInput?: string,
): WorktreeResult {
  const issueNumber = assertPositiveNumber(issueInput, "issue number");
  const { primaryRoot, parentDir, repoName, config } = repoContext(cwd);
  const worktreeDir = path.join(parentDir, issueWorktreeName(repoName, issueNumber));
  const port = resolveFactoryPort("issue", issueNumber);

  if (existsSync(worktreeDir)) {
    if (!isManagedLinkedWorktree(worktreeDir, primaryRoot)) {
      throw new Error(
        `directory already exists and is not a linked worktree for this repo: ${worktreeDir}`,
      );
    }
    const setup = prepareWorktree(primaryRoot, worktreeDir, config);
    return {
      status: "reused",
      kind: "issue",
      number: issueNumber,
      path: worktreeDir,
      branch: getCurrentBranch(worktreeDir),
      port,
      setup,
    };
  }

  const metadata =
    slugInput && prefixInput ? { labels: [] } : getIssueMetadata(primaryRoot, issueNumber);
  const slug = slugify(slugInput ?? metadata.title ?? "work") || "work";
  const prefix = prefixInput ?? branchTypeFromLabels(metadata.labels);
  const branch = issueBranchName(issueNumber, slug, prefix);

  const existingWorktree = findWorktreeForBranch(primaryRoot, branch);
  if (existingWorktree) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${existingWorktree}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  if (refExists(primaryRoot, `refs/heads/${branch}`)) {
    runGit(primaryRoot, ["worktree", "add", worktreeDir, branch]);
  } else {
    runGit(primaryRoot, ["worktree", "add", "-b", branch, worktreeDir, selectedBaseRef]);
  }

  const setup = prepareWorktree(primaryRoot, worktreeDir, config);
  return {
    status: "created",
    kind: "issue",
    number: issueNumber,
    path: worktreeDir,
    branch,
    port,
    setup,
  };
}

export function cleanIssueWorktree(cwd: string, issueInput: string): WorktreeResult {
  const issueNumber = assertPositiveNumber(issueInput, "issue number");
  const { primaryRoot, parentDir, repoName } = repoContext(cwd);
  const worktreeDir = path.join(parentDir, issueWorktreeName(repoName, issueNumber));
  if (!existsSync(worktreeDir)) throw new Error(`worktree directory not found: ${worktreeDir}`);
  runGit(primaryRoot, ["worktree", "remove", worktreeDir]);
  return {
    status: "removed",
    kind: "issue",
    number: issueNumber,
    path: worktreeDir,
    port: resolveFactoryPort("issue", issueNumber),
  };
}

interface PrMetadata {
  headRefName?: string;
  authorLogin?: string;
}

function getPrMetadata(primaryRoot: string, prNumber: number): PrMetadata {
  const result = runCommand(
    "gh",
    ["pr", "view", String(prNumber), "--json", "headRefName,author"],
    primaryRoot,
    { allowFailure: true },
  );
  if (!result.ok || !result.stdout.trim()) return {};
  try {
    const parsed = JSON.parse(result.stdout) as {
      headRefName?: string;
      author?: { login?: string };
    };
    return {
      ...(parsed.headRefName ? { headRefName: parsed.headRefName } : {}),
      ...(parsed.author?.login ? { authorLogin: parsed.author.login } : {}),
    };
  } catch {
    return {};
  }
}

export function createPrWorktree(cwd: string, prInput: string): WorktreeResult {
  const prNumber = assertPositiveNumber(prInput, "PR number");
  const { primaryRoot, parentDir, repoName, config } = repoContext(cwd);
  const worktreeDir = path.join(parentDir, prWorktreeName(repoName, prNumber));
  const port = resolveFactoryPort("pr", prNumber);

  if (existsSync(worktreeDir)) {
    if (!isManagedLinkedWorktree(worktreeDir, primaryRoot)) {
      throw new Error(
        `directory already exists and is not a linked worktree for this repo: ${worktreeDir}`,
      );
    }
    const noCopyConfig = {
      ...config,
      worktree: { ...config.worktree, copyFiles: [] },
    };
    const setup = prepareWorktree(
      primaryRoot,
      worktreeDir,
      noCopyConfig,
      false,
      "PR worktree reuse does not rerun setup",
    );
    return {
      status: "reused",
      kind: "pr",
      number: prNumber,
      path: worktreeDir,
      branch: getCurrentBranch(worktreeDir),
      port,
      setup,
    };
  }

  const metadata = getPrMetadata(primaryRoot, prNumber);
  if (metadata.headRefName) {
    const existingWorktree = findWorktreeForBranch(primaryRoot, metadata.headRefName);
    if (existingWorktree) {
      throw new Error(
        `PR #${prNumber} branch '${metadata.headRefName}' is already checked out in worktree: ${existingWorktree}`,
      );
    }
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  runGit(primaryRoot, ["worktree", "add", "--detach", worktreeDir, selectedBaseRef]);
  const checkout = runCommand("gh", ["pr", "checkout", String(prNumber)], worktreeDir, {
    allowFailure: true,
  });
  if (!checkout.ok) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    throw new Error(
      `gh pr checkout ${prNumber} failed: ${checkout.stderr.trim() || checkout.stdout.trim()}`,
    );
  }

  const trusted = shouldRunPrSetup(config, {
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
  });
  const reason =
    config.worktree.prSetup === "never"
      ? "prSetup is never"
      : config.worktree.prSetup === "trusted-authors"
        ? `PR author is not in trustedPrAuthors${metadata.authorLogin ? `: ${metadata.authorLogin}` : ""}`
        : "setup disabled";
  const prPrepareConfig = trusted
    ? config
    : { ...config, worktree: { ...config.worktree, copyFiles: [] } };
  const setup = prepareWorktree(primaryRoot, worktreeDir, prPrepareConfig, trusted, reason);

  return {
    status: "created",
    kind: "pr",
    number: prNumber,
    path: worktreeDir,
    branch: getCurrentBranch(worktreeDir),
    port,
    setup,
  };
}

export function cleanPrWorktree(cwd: string, prInput: string): WorktreeResult {
  const prNumber = assertPositiveNumber(prInput, "PR number");
  const { primaryRoot, parentDir, repoName } = repoContext(cwd);
  const worktreeDir = path.join(parentDir, prWorktreeName(repoName, prNumber));
  if (!existsSync(worktreeDir)) throw new Error(`PR worktree directory not found: ${worktreeDir}`);
  runGit(primaryRoot, ["worktree", "remove", worktreeDir]);
  return {
    status: "removed",
    kind: "pr",
    number: prNumber,
    path: worktreeDir,
    port: resolveFactoryPort("pr", prNumber),
  };
}

export function removeDirectoryIfEmpty(dir: string): void {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: false });
}
