import { copyFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig, type FactoryConfig } from "./config.js";
import { ensureNoSymlinkPath } from "./fs-safety.js";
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
import { parsePositiveInteger } from "./number.js";
import { resolveFactoryPort } from "./ports.js";
import { evaluatePrSetup, type PrSetupDecision } from "./trust.js";

export interface SetupResult {
  status: "ran" | "skipped";
  reason?: string;
  commands: string[];
}

export interface ActiveWorktreeResult {
  status: "created" | "reused";
  kind: "issue" | "pr";
  number: number;
  path: string;
  branch?: string;
  port: number;
  setup?: SetupResult;
  nextSkillCommand: string;
  cleanupCommand: string;
}

export interface RemovedWorktreeResult {
  status: "removed";
  kind: "issue" | "pr";
  number: number;
  path: string;
}

export type WorktreeResult = ActiveWorktreeResult | RemovedWorktreeResult;

type WorktreeKind = WorktreeResult["kind"];

interface WorktreeTarget {
  kind: WorktreeKind;
  number: number;
  primaryRoot: string;
  config: FactoryConfig;
  worktreeDir: string;
  port: number;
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

function worktreeTarget(cwd: string, input: string, kind: WorktreeKind): WorktreeTarget {
  const number = parsePositiveInteger(input, kind === "pr" ? "PR number" : "issue number");
  const { primaryRoot, parentDir, repoName, config } = repoContext(cwd);
  const name =
    kind === "pr" ? prWorktreeName(repoName, number) : issueWorktreeName(repoName, number);
  return {
    kind,
    number,
    primaryRoot,
    config,
    worktreeDir: path.join(parentDir, name),
    port: resolveFactoryPort(kind, number),
  };
}

function realPathSafe(target: string): string {
  try {
    return path.normalize(realpathSync.native(target));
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

function assertReusableWorktree(worktreeDir: string, primaryRoot: string): void {
  if (!isManagedLinkedWorktree(worktreeDir, primaryRoot)) {
    throw new Error(
      `directory already exists and is not a linked worktree for this repo: ${worktreeDir}`,
    );
  }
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

function copyConfiguredFiles(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
): string[] {
  const copied: string[] = [];
  for (const entry of config.worktree.copyFiles) {
    const source = resolveInside(primaryRoot, entry.from);
    const destination = resolveInside(worktreeDir, entry.to);
    ensureNoSymlinkPath(primaryRoot, entry.from);
    ensureNoSymlinkPath(worktreeDir, entry.to);
    if (!existsSync(source)) continue;
    if (entry.ifMissing !== false && existsSync(destination)) continue;
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    copied.push(`${entry.from} -> ${entry.to}`);
  }
  return copied;
}

function configWithoutCopyFiles(config: FactoryConfig): FactoryConfig {
  return {
    ...config,
    worktree: { ...config.worktree, copyFiles: [] },
  };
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
  policy: PrSetupDecision,
): SetupResult {
  if (!policy.enabled) return { status: "skipped", reason: policy.reason, commands: [] };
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
  setupPolicy: PrSetupDecision = { enabled: true },
): SetupResult {
  copyConfiguredFiles(primaryRoot, worktreeDir, config);
  return runConfiguredSetup(worktreeDir, config, setupPolicy);
}

function activeWorktreeResult(
  target: WorktreeTarget,
  status: ActiveWorktreeResult["status"],
  branch: string | undefined,
  setup: SetupResult,
): ActiveWorktreeResult {
  const nextSkillCommand =
    target.kind === "pr" ? `/factory-triage ${target.number}` : `/factory-run ${target.number}`;
  const cleanupCommand =
    target.kind === "pr"
      ? `software-factory worktree clean-pr ${target.number}`
      : `software-factory worktree clean ${target.number}`;
  return {
    status,
    kind: target.kind,
    number: target.number,
    path: target.worktreeDir,
    ...(branch ? { branch } : {}),
    port: target.port,
    setup,
    nextSkillCommand,
    cleanupCommand,
  };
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
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  const { primaryRoot, config, worktreeDir } = target;

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    const setup = prepareWorktree(primaryRoot, worktreeDir, config);
    return activeWorktreeResult(target, "reused", getCurrentBranch(worktreeDir), setup);
  }

  const metadata =
    slugInput && prefixInput ? { labels: [] } : getIssueMetadata(primaryRoot, target.number);
  const slug = slugify(slugInput ?? metadata.title ?? "work") || "work";
  const prefix = prefixInput ?? branchTypeFromLabels(metadata.labels);
  const branch = issueBranchName(target.number, slug, prefix);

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
  return activeWorktreeResult(target, "created", branch, setup);
}

function cleanWorktree(cwd: string, input: string, kind: WorktreeKind): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  if (!existsSync(target.worktreeDir)) {
    const label = kind === "pr" ? "PR worktree" : "worktree";
    throw new Error(`${label} directory not found: ${target.worktreeDir}`);
  }
  runGit(target.primaryRoot, ["worktree", "remove", target.worktreeDir]);
  return {
    status: "removed",
    kind,
    number: target.number,
    path: target.worktreeDir,
  };
}

export function cleanIssueWorktree(cwd: string, issueInput: string): RemovedWorktreeResult {
  return cleanWorktree(cwd, issueInput, "issue");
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

export function createPrWorktree(cwd: string, prInput: string): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  const { primaryRoot, config, worktreeDir } = target;

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    const setup = prepareWorktree(primaryRoot, worktreeDir, configWithoutCopyFiles(config), {
      enabled: false,
      reason: "PR worktree reuse does not rerun setup",
    });
    return activeWorktreeResult(target, "reused", getCurrentBranch(worktreeDir), setup);
  }

  const metadata = getPrMetadata(primaryRoot, target.number);
  if (metadata.headRefName) {
    const existingWorktree = findWorktreeForBranch(primaryRoot, metadata.headRefName);
    if (existingWorktree) {
      throw new Error(
        `PR #${target.number} branch '${metadata.headRefName}' is already checked out in worktree: ${existingWorktree}`,
      );
    }
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  runGit(primaryRoot, ["worktree", "add", "--detach", worktreeDir, selectedBaseRef]);
  const checkout = runCommand("gh", ["pr", "checkout", String(target.number)], worktreeDir, {
    allowFailure: true,
  });
  if (!checkout.ok) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    throw new Error(
      `gh pr checkout ${target.number} failed: ${checkout.stderr.trim() || checkout.stdout.trim()}`,
    );
  }

  const setupPolicy = evaluatePrSetup(config, {
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
  });
  const prPrepareConfig = setupPolicy.enabled ? config : configWithoutCopyFiles(config);
  let setup: SetupResult;
  try {
    setup = prepareWorktree(primaryRoot, worktreeDir, prPrepareConfig, setupPolicy);
  } catch (error) {
    // PR worktree reuse never re-runs setup, so a partially prepared worktree
    // must not survive creation; remove it so a retry starts cleanly.
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    throw error;
  }

  return activeWorktreeResult(target, "created", getCurrentBranch(worktreeDir), setup);
}

export function cleanPrWorktree(cwd: string, prInput: string): RemovedWorktreeResult {
  return cleanWorktree(cwd, prInput, "pr");
}
