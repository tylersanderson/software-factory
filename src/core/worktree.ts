import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { loadConfig, type FactoryConfig, type SetupCommandConfig } from "./config.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { buildSetupEnvironment } from "./process-env.js";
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
import { githubRepoArgs } from "./github.js";
import { findControlPlanePaths } from "./control-plane.js";
import { assertSafeHooksPathForPr } from "./git-hooks.js";
import { evaluatePrCheckout, evaluatePrSetup, type PrSetupDecision } from "./trust.js";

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
  nextAction: {
    skill: "factory-run" | "factory-triage";
    arguments: string[];
    instruction: string;
  };
  cleanupCommand: string;
  warnings: string[];
}

export interface RemovedWorktreeResult {
  status: "removed" | "missing";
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
  const config = loadConfig(primaryRoot);
  return {
    primaryRoot,
    parentDir: path.resolve(primaryRoot, config.layout.worktreeParent),
    repoName: path.basename(primaryRoot),
    config,
  };
}

function worktreeTarget(cwd: string, input: string, kind: WorktreeKind): WorktreeTarget {
  const number = parsePositiveInteger(input, kind === "pr" ? "PR number" : "issue number");
  const { primaryRoot, parentDir, repoName, config } = repoContext(cwd);
  const name =
    kind === "pr"
      ? prWorktreeName(repoName, number, config.layout.prName)
      : issueWorktreeName(repoName, number, config.layout.issueName);
  return {
    kind,
    number,
    primaryRoot,
    config,
    worktreeDir: path.join(parentDir, name),
    port: resolveFactoryPort(kind, number, config.ports),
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

function baseRef(primaryRoot: string, config: FactoryConfig): { ref: string; warnings: string[] } {
  const remote = config.provider.remote;
  const remoteBranch = `${remote}/${config.baseBranch}`;
  const remoteRef = `refs/remotes/${remote}/${config.baseBranch}`;
  const warnings: string[] = [];
  let fetchResult: { ok: boolean; stdout: string; stderr: string } | undefined;
  if (config.provider.fetch) {
    fetchResult = runGit(primaryRoot, ["fetch", remote, config.baseBranch, "--quiet"], {
      allowFailure: true,
    });
  }
  const hasRemoteRef = refExists(primaryRoot, remoteRef);
  if (fetchResult && !fetchResult.ok) {
    const detail = sanitizeProcessOutput(
      fetchResult.stderr.trim() || fetchResult.stdout.trim(),
      300,
    );
    warnings.push(
      `unable to fetch ${remoteBranch}${detail ? ` (${detail})` : ""}; using ${hasRemoteRef ? `possibly stale ${remoteBranch}` : `local ${config.baseBranch}`}`,
    );
  } else if (fetchResult?.ok && !hasRemoteRef) {
    warnings.push(`${remoteBranch} was not found after fetch; using local ${config.baseBranch}`);
  }
  return {
    ref: hasRemoteRef ? remoteBranch : config.baseBranch,
    warnings,
  };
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

function shouldRunSetupCommand(worktreeDir: string, command: SetupCommandConfig): boolean {
  if (command.ifFileExists && !existsSync(resolveInside(worktreeDir, command.ifFileExists)))
    return false;
  if (command.ifMissing && existsSync(resolveInside(worktreeDir, command.ifMissing))) return false;
  return true;
}

function displaySetupCommand(setup: SetupCommandConfig): string {
  if (setup.shellCommand !== undefined) return setup.shellCommand;
  return [setup.executable, ...setup.args].join(" ");
}

function assertNoWindowsLineBreaks(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${field} cannot contain line breaks when invoked through cmd.exe`);
  }
}

function escapeWindowsPercent(value: string): string {
  return value.replace(/%/g, "%%cd:~,%");
}

function quoteWindowsBatchCommand(value: string): string {
  assertNoWindowsLineBreaks(value, "setup executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new Error(`setup executable is unsafe to invoke through cmd.exe: ${value}`);
  }
  return `"${escapeWindowsPercent(value)}"`;
}

function quoteWindowsBatchArgument(value: string): string {
  assertNoWindowsLineBreaks(value, "setup argument");
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes++;
      continue;
    }
    if (char === '"') {
      quoted += "\\".repeat(backslashes * 2) + '""';
    } else {
      quoted += "\\".repeat(backslashes) + char;
    }
    backslashes = 0;
  }
  return escapeWindowsPercent(`${quoted}${"\\".repeat(backslashes * 2)}"`);
}

function spawnWindowsBatchCommand(
  setup: Extract<SetupCommandConfig, { executable: string }>,
  worktreeDir: string,
  env: NodeJS.ProcessEnv,
) {
  const executable = path.normalize(
    /\.(?:cmd|bat)$/i.test(setup.executable) ? setup.executable : `${setup.executable}.cmd`,
  );
  const commandLine = [
    quoteWindowsBatchCommand(executable),
    ...setup.args.map(quoteWindowsBatchArgument),
  ].join(" ");
  const comspec =
    Object.entries(env).find(([key]) => key.toLowerCase() === "comspec")?.[1] ?? "cmd.exe";
  return spawnSync(comspec, ["/d", "/e:on", "/v:off", "/s", "/c", `"${commandLine}"`], {
    cwd: worktreeDir,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: setup.timeoutSeconds * 1000,
    windowsVerbatimArguments: true,
  });
}

function runOneSetupCommand(setup: SetupCommandConfig, worktreeDir: string): void {
  const env = buildSetupEnvironment(setup.passEnv);
  const timeout = setup.timeoutSeconds * 1000;
  let result: SpawnSyncReturns<string>;
  if (setup.shellCommand !== undefined) {
    result = spawnSync(setup.shellCommand, {
      cwd: worktreeDir,
      env,
      shell: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    });
  } else {
    result = spawnSync(setup.executable, setup.args, {
      cwd: worktreeDir,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    });
    const errorCode =
      result.error instanceof Error ? (result.error as NodeJS.ErrnoException).code : undefined;
    if (process.platform === "win32" && (errorCode === "ENOENT" || errorCode === "EINVAL")) {
      result = spawnWindowsBatchCommand(setup, worktreeDir, env);
    }
  }

  const display = sanitizeProcessOutput(displaySetupCommand(setup));
  if (result.error) {
    const errorCode = (result.error as NodeJS.ErrnoException).code;
    if (errorCode === "ETIMEDOUT") {
      throw new Error(
        `setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}`,
      );
    }
    throw new Error(
      `setup command could not start in ${worktreeDir}: ${display}\n${sanitizeProcessOutput(result.error.message)}`,
    );
  }
  if (result.status !== 0) {
    const output = sanitizeProcessOutput(result.stderr || result.stdout || "");
    const exit =
      result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
    throw new Error(`setup command failed in ${worktreeDir} (${exit}): ${display}\n${output}`);
  }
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
    runOneSetupCommand(setup, worktreeDir);
    commands.push(displaySetupCommand(setup));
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
  warnings: string[] = [],
): ActiveWorktreeResult {
  const skill = target.kind === "pr" ? ("factory-triage" as const) : ("factory-run" as const);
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
    nextAction: {
      skill,
      arguments: [String(target.number)],
      instruction: `Invoke the ${skill} workflow for ${target.kind} #${target.number} using your configured agent host; see .factory/context.md for host-specific invocation.`,
    },
    cleanupCommand,
    warnings,
  };
}

interface IssueMetadata {
  title?: string;
  labels: string[];
}

function getIssueMetadata(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): { metadata: IssueMetadata; warnings: string[] } {
  const result = runCommand(
    "gh",
    [
      "issue",
      "view",
      String(issueNumber),
      "--json",
      "title,labels",
      ...githubRepoArgs(primaryRoot, remote),
    ],
    primaryRoot,
    { allowFailure: true },
  );
  const fallback = {
    metadata: { labels: [] },
    warnings: [
      `unable to load issue #${issueNumber} metadata; using fallback title 'work' and branch prefix 'chore'`,
    ],
  };
  if (!result.ok || !result.stdout.trim()) return fallback;
  try {
    const parsed = JSON.parse(result.stdout) as { title?: string; labels?: { name?: string }[] };
    return {
      metadata: {
        ...(parsed.title ? { title: parsed.title } : {}),
        labels: (parsed.labels ?? []).map((label) => label.name ?? "").filter(Boolean),
      },
      warnings: [],
    };
  } catch {
    return fallback;
  }
}

export interface CreateIssueWorktreeOptions {
  noFetch?: boolean;
}

export function createIssueWorktree(
  cwd: string,
  issueInput: string,
  slugInput?: string,
  prefixInput?: string,
  options: CreateIssueWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  if (options.noFetch) {
    target.config = {
      ...target.config,
      provider: { ...target.config.provider, fetch: false },
    };
  }
  const { primaryRoot, config, worktreeDir } = target;

  const warnings: string[] = [];
  let metadata: IssueMetadata = { labels: [] };
  if (!slugInput || !prefixInput) {
    const issueMetadata = getIssueMetadata(primaryRoot, target.number, config.provider.remote);
    metadata = issueMetadata.metadata;
    warnings.push(...issueMetadata.warnings);
  }
  const slug = slugify(slugInput ?? metadata.title ?? "work") || "work";
  const prefix = prefixInput ?? branchTypeFromLabels(metadata.labels);
  const branch = issueBranchName(target.number, slug, prefix);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    const currentBranch = getCurrentBranch(worktreeDir);
    if (currentBranch !== branch) {
      throw new Error(
        `existing worktree for issue #${target.number} is on branch '${currentBranch || "unknown"}', expected '${branch}'. Clean it and recreate the worktree instead of reusing ambiguous state.`,
      );
    }
    const setup = prepareWorktree(primaryRoot, worktreeDir, config);
    return activeWorktreeResult(target, "reused", currentBranch, setup, warnings);
  }

  const existingWorktree = findWorktreeForBranch(primaryRoot, branch);
  if (existingWorktree) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${existingWorktree}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  warnings.push(...selectedBaseRef.warnings);
  if (refExists(primaryRoot, `refs/heads/${branch}`)) {
    runGit(primaryRoot, ["worktree", "add", worktreeDir, branch]);
  } else {
    runGit(primaryRoot, ["worktree", "add", "-b", branch, worktreeDir, selectedBaseRef.ref]);
  }

  let setup: SetupResult;
  try {
    setup = prepareWorktree(primaryRoot, worktreeDir, config);
  } catch (error) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    throw error;
  }
  return activeWorktreeResult(target, "created", branch, setup, warnings);
}

export interface CleanWorktreeOptions {
  force?: boolean;
  ifExists?: boolean;
}

function cleanWorktree(
  cwd: string,
  input: string,
  kind: WorktreeKind,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  if (!existsSync(target.worktreeDir)) {
    if (options.ifExists === true) {
      return {
        status: "missing",
        kind,
        number: target.number,
        path: target.worktreeDir,
      };
    }
    const label = kind === "pr" ? "PR worktree" : "worktree";
    throw new Error(
      `${label} directory not found: ${target.worktreeDir}. Use --if-exists when missing worktrees are acceptable.`,
    );
  }
  runGit(
    target.primaryRoot,
    ["worktree", "remove", ...(options.force === true ? ["--force"] : []), target.worktreeDir],
    { allowFailure: false },
  );
  return {
    status: "removed",
    kind,
    number: target.number,
    path: target.worktreeDir,
  };
}

export function cleanIssueWorktree(
  cwd: string,
  issueInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  return cleanWorktree(cwd, issueInput, "issue", options);
}

interface PrMetadata {
  headRefName: string;
  headRefOid: string;
  authorLogin?: string;
  files: string[];
  filesIncomplete: boolean;
}

export interface CreatePrWorktreeOptions {
  allowUntrusted?: boolean;
  allowControlPlaneChanges?: boolean;
}

function getPrMetadata(primaryRoot: string, prNumber: number, remote: string): PrMetadata {
  const result = runCommand(
    "gh",
    [
      "pr",
      "view",
      String(prNumber),
      "--json",
      "headRefName,headRefOid,author,files,changedFiles",
      ...githubRepoArgs(primaryRoot, remote),
    ],
    primaryRoot,
    { allowFailure: true },
  );
  if (!result.ok || !result.stdout.trim()) {
    throw new Error(
      `unable to load required PR #${prNumber} metadata; refusing to create a PR worktree without trust information`,
    );
  }
  try {
    const parsed = JSON.parse(result.stdout) as {
      headRefName?: unknown;
      headRefOid?: unknown;
      author?: { login?: unknown };
      files?: unknown;
      changedFiles?: unknown;
    };
    if (typeof parsed.headRefName !== "string" || typeof parsed.headRefOid !== "string") {
      throw new Error("missing head branch or head commit");
    }
    if (!Array.isArray(parsed.files) || parsed.files.some((file) => typeof file !== "object")) {
      throw new Error("missing or invalid changed-file list");
    }
    const files = parsed.files.map((file) => {
      if (!file || typeof (file as { path?: unknown }).path !== "string") {
        throw new Error("invalid changed-file path");
      }
      return (file as { path: string }).path;
    });
    if (typeof parsed.changedFiles !== "number" || !Number.isInteger(parsed.changedFiles)) {
      throw new Error("missing changed-file count");
    }
    return {
      headRefName: parsed.headRefName,
      headRefOid: parsed.headRefOid,
      ...(typeof parsed.author?.login === "string" ? { authorLogin: parsed.author.login } : {}),
      files,
      filesIncomplete: parsed.changedFiles !== files.length,
    };
  } catch (error) {
    throw new Error(
      `unable to parse required PR #${prNumber} metadata; refusing to create a PR worktree without trust information`,
      { cause: error },
    );
  }
}

function assertPrCheckoutAllowed(
  config: FactoryConfig,
  metadata: PrMetadata,
  prNumber: number,
  options: CreatePrWorktreeOptions,
): void {
  const decision = evaluatePrCheckout(
    config,
    {
      ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
    },
    { allowUntrusted: options.allowUntrusted === true },
  );
  if (!decision.enabled) {
    const remediation =
      decision.reason === "prCheckout is never"
        ? "Enable PR checkout intentionally in trusted project configuration if this repository supports PR worktrees."
        : "Add the exact author login to worktree.trustedPrAuthors, or after explicit human review rerun with --allow-untrusted.";
    throw new Error(`PR #${prNumber} checkout refused: ${decision.reason}. ${remediation}`);
  }

  if (metadata.filesIncomplete && options.allowControlPlaneChanges !== true) {
    throw new Error(
      `PR #${prNumber} checkout refused because the changed-file list is incomplete; control-plane changes cannot be ruled out. After explicit human review, rerun with --allow-control-plane-changes.`,
    );
  }

  const controlPlanePaths = findControlPlanePaths(metadata.files);
  if (controlPlanePaths.length > 0 && options.allowControlPlaneChanges !== true) {
    throw new Error(
      `PR #${prNumber} checkout refused because it modifies agent/control-plane files:\n${controlPlanePaths
        .map((file) => `- ${sanitizeProcessOutput(file, 500)}`)
        .join("\n")}\nAfter explicit human review, rerun with --allow-control-plane-changes.`,
    );
  }
}

function quoteGitConfigParameter(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function gitConfigOverrideEnv(entries: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const parsedCount = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
  const offset = Number.isInteger(parsedCount) && parsedCount >= 0 ? parsedCount : 0;
  const keys = Object.keys(entries);
  env.GIT_CONFIG_COUNT = String(offset + keys.length);
  keys.forEach((key, index) => {
    env[`GIT_CONFIG_KEY_${offset + index}`] = key;
    env[`GIT_CONFIG_VALUE_${offset + index}`] = entries[key];
  });
  const parameters = keys
    .map((key) => `${quoteGitConfigParameter(key)}=${quoteGitConfigParameter(entries[key]!)}`)
    .join(" ");
  env.GIT_CONFIG_PARAMETERS = env.GIT_CONFIG_PARAMETERS
    ? `${env.GIT_CONFIG_PARAMETERS} ${parameters}`
    : parameters;
  return env;
}

function createEmptyHooksIsolation(): { env: NodeJS.ProcessEnv; cleanup: () => void } {
  const hooksDir = mkdtempSync(path.join(tmpdir(), "software-factory-empty-hooks-"));
  return {
    env: gitConfigOverrideEnv({ "core.hooksPath": hooksDir }),
    cleanup: () => {
      rmSync(hooksDir, { recursive: true, force: true });
    },
  };
}

function assertPrHeadMatches(
  worktreeDir: string,
  expectedOid: string,
  prNumber: number,
  env?: NodeJS.ProcessEnv,
): void {
  const actualOid = runGit(worktreeDir, ["rev-parse", "HEAD"], { env }).stdout.trim();
  if (actualOid.toLowerCase() !== expectedOid.toLowerCase()) {
    throw new Error(
      `worktree HEAD ${actualOid} does not match PR #${prNumber} head ${expectedOid}; the worktree is stale or ambiguous. Clean and recreate it rather than reusing it.`,
    );
  }
}

export function createPrWorktree(
  cwd: string,
  prInput: string,
  options: CreatePrWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  const { primaryRoot, config, worktreeDir } = target;
  const metadata = getPrMetadata(primaryRoot, target.number, config.provider.remote);
  assertPrCheckoutAllowed(config, metadata, target.number, options);
  assertSafeHooksPathForPr(primaryRoot, worktreeDir);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    const setup = prepareWorktree(primaryRoot, worktreeDir, configWithoutCopyFiles(config), {
      enabled: false,
      reason: "PR worktree reuse does not rerun setup",
    });
    return activeWorktreeResult(target, "reused", getCurrentBranch(worktreeDir), setup);
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  const prWarnings = selectedBaseRef.warnings;
  const hooksIsolation = createEmptyHooksIsolation();
  try {
    let added = false;
    try {
      runGit(primaryRoot, ["worktree", "add", "--detach", worktreeDir, selectedBaseRef.ref], {
        env: hooksIsolation.env,
      });
      added = true;
      assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
      const checkout = runCommand(
        "gh",
        [
          "pr",
          "checkout",
          String(target.number),
          "--detach",
          ...githubRepoArgs(primaryRoot, config.provider.remote),
        ],
        worktreeDir,
        {
          allowFailure: true,
          env: hooksIsolation.env,
        },
      );
      if (!checkout.ok) {
        throw new Error(
          `gh pr checkout ${target.number} failed: ${sanitizeProcessOutput(checkout.stderr.trim() || checkout.stdout.trim())}`,
        );
      }
      assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
      assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number, hooksIsolation.env);
    } catch (error) {
      if (added) {
        runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], {
          allowFailure: true,
          env: hooksIsolation.env,
        });
      }
      throw error;
    }
  } finally {
    hooksIsolation.cleanup();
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

  return activeWorktreeResult(target, "created", getCurrentBranch(worktreeDir), setup, prWarnings);
}

export function cleanPrWorktree(
  cwd: string,
  prInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  return cleanWorktree(cwd, prInput, "pr", options);
}
