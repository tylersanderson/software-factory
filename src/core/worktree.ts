import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { loadConfig, type FactoryConfig, type SetupCommandConfig } from "./config.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { resolveWindowsExecutable } from "./windows-executable.js";
import { buildSetupEnvironment } from "./process-env.js";
import { ensureNoSymlinkPath } from "./fs-safety.js";
import {
  getCurrentBranch,
  getPrimaryCheckoutRoot,
  getRepositoryRoot,
  isLinkedWorktree,
  listWorktrees,
  resolveInside,
  runCommand,
  runGit,
  sanitizeGitEnvironment,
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
import { githubRepoArgs, githubRepoTarget } from "./github.js";
import { fetchPrMetadata, prMetadataPaths, type PrMetadata } from "./pr-metadata.js";
import { findMatchingPrApproval, type PrExceptionKind } from "./pr-approvals.js";
import { findControlPlanePaths } from "./control-plane.js";
import { assertSafeHooksPathForPr } from "./git-hooks.js";
import { evaluatePrCheckout, evaluatePrSetup, type PrSetupDecision } from "./trust.js";
import { readWorktreeGitFile, worktreeGitFileMatches } from "./worktree-gitfile.js";
import { withFactoryLock } from "./lock.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";
import { FactoryError } from "./errors.js";
import {
  executeIsolatedCommand,
  setupCommandAsShellText,
  assertIsolationConfigured,
} from "./isolation.js";
import { assertIssueImplementationAllowed, loadIssueLifecycleInspection } from "./lifecycle.js";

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
  deletedBranch?: string;
}

export type WorktreeResult = ActiveWorktreeResult | RemovedWorktreeResult;

export type WorktreeKind = WorktreeResult["kind"];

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
  const top = getRepositoryRoot(dir);
  if (!top) return false;
  return (
    realPathSafe(top) === realPathSafe(dir) &&
    realPathSafe(getPrimaryCheckoutRoot(dir)) === realPathSafe(primaryRoot)
  );
}

function assertReusableWorktree(worktreeDir: string, primaryRoot: string): void {
  if (
    !isManagedLinkedWorktree(worktreeDir, primaryRoot) ||
    !findRegisteredWorktree(primaryRoot, worktreeDir)
  ) {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `directory already exists and is not a registered linked worktree for this repo: ${worktreeDir}`,
    );
  }
}

function findRegisteredWorktree(primaryRoot: string, worktreeDir: string) {
  return listWorktrees(primaryRoot).find(
    (worktree) => realPathSafe(worktree.path) === realPathSafe(worktreeDir),
  );
}

function findWorktreeForBranch(primaryRoot: string, branch: string): string | undefined {
  return listWorktrees(primaryRoot).find((worktree) => worktree.branch === branch)?.path;
}

function refExists(cwd: string, ref: string): boolean {
  return runGit(cwd, ["show-ref", "--verify", "--quiet", ref], { allowFailure: true }).ok;
}

function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return runGit(cwd, ["merge-base", "--is-ancestor", ancestor, descendant], {
    allowFailure: true,
  }).ok;
}

function baseRef(
  primaryRoot: string,
  config: FactoryConfig,
): { ref: string; exists: boolean; warnings: string[] } {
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
  const ref = hasRemoteRef ? remoteBranch : config.baseBranch;
  const exists = hasRemoteRef || refExists(primaryRoot, `refs/heads/${config.baseBranch}`);
  return {
    ref,
    exists,
    warnings,
  };
}

function writeFileAtomicBuffer(filePath: string, content: Buffer, mode?: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const temp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    let created = false;
    try {
      writeFileSync(temp, content, { ...(mode === undefined ? {} : { mode }), flag: "wx" });
      created = true;
      renameSync(temp, filePath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" && !created) continue;
      rmSync(temp, { force: true });
      throw error;
    }
  }
  throw new Error(`unable to create a unique temporary file for ${filePath}`);
}

interface WorktreePreparationState {
  schemaVersion: 1;
  path: string;
  phase: "prepared" | "copying" | "setup" | "created";
  copyComplete: boolean;
  setupComplete: boolean;
  copiedFiles: string[];
  setupCommands: string[];
  setupCommandKeys?: string[];
  activeSetupCommandKey?: string;
  setupStatus?: SetupResult["status"];
  baseRef?: string;
  baseOid?: string;
  copySourceOid?: string;
  branch?: string;
  branchOid?: string;
  updatedAt: string;
}

function worktreeStatePath(primaryRoot: string, worktreeDir: string): string {
  const key = createHash("sha256").update(realPathSafe(worktreeDir)).digest("hex").slice(0, 24);
  return path.join(primaryRoot, ".factory", "worktree-state", `${key}.json`);
}

function writeWorktreeState(
  primaryRoot: string,
  worktreeDir: string,
  state: Omit<WorktreePreparationState, "schemaVersion" | "updatedAt" | "path">,
): void {
  writeFileAtomicBuffer(
    worktreeStatePath(primaryRoot, worktreeDir),
    Buffer.from(
      `${JSON.stringify({ schemaVersion: 1, path: realPathSafe(worktreeDir), ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    ),
  );
}

function readWorktreeState(
  primaryRoot: string,
  worktreeDir: string,
): WorktreePreparationState | null {
  try {
    if (!existsSync(worktreeStatePath(primaryRoot, worktreeDir))) return null;
    const parsed = JSON.parse(
      readFileSync(worktreeStatePath(primaryRoot, worktreeDir), "utf8"),
    ) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
      typeof (parsed as { copyComplete?: unknown }).copyComplete !== "boolean" ||
      typeof (parsed as { setupComplete?: unknown }).setupComplete !== "boolean" ||
      typeof (parsed as { path?: unknown }).path !== "string" ||
      !Array.isArray((parsed as { copiedFiles?: unknown }).copiedFiles) ||
      !Array.isArray((parsed as { setupCommands?: unknown }).setupCommands) ||
      ((parsed as { setupCommandKeys?: unknown }).setupCommandKeys !== undefined &&
        (!Array.isArray((parsed as { setupCommandKeys?: unknown }).setupCommandKeys) ||
          (parsed as { setupCommandKeys: unknown[] }).setupCommandKeys.some(
            (key) => typeof key !== "string",
          ))) ||
      ((parsed as { activeSetupCommandKey?: unknown }).activeSetupCommandKey !== undefined &&
        typeof (parsed as { activeSetupCommandKey?: unknown }).activeSetupCommandKey !== "string")
    ) {
      return null;
    }
    return parsed as WorktreePreparationState;
  } catch {
    return null;
  }
}

function committedFileContent(primaryRoot: string, relativePath: string): Buffer | null {
  const gitPath = relativePath.replaceAll("\\", "/");
  try {
    return execFileSync("git", ["show", `HEAD:${gitPath}`], {
      cwd: primaryRoot,
      maxBuffer: 64 * 1024 * 1024,
      env: sanitizeGitEnvironment(process.env),
    });
  } catch {
    return null;
  }
}

function copyConfiguredFiles(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
  warnings: string[] = [],
): string[] {
  const copied: string[] = [];
  for (const entry of config.worktree.copyFiles) {
    resolveInside(primaryRoot, entry.from);
    const destination = resolveInside(worktreeDir, entry.to);
    ensureNoSymlinkPath(worktreeDir, entry.to);
    if (entry.ifMissing !== false && existsSync(destination)) continue;

    const sourcePathspec = `:(literal)${entry.from.replaceAll("\\", "/")}`;
    const treeEntry = runGit(primaryRoot, ["ls-tree", "-z", "HEAD", "--", sourcePathspec], {
      allowFailure: true,
    });
    if (!treeEntry.ok) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: unable to verify the committed source file type`,
      );
      continue;
    }
    const treeRecord = treeEntry.stdout.split("\0")[0] ?? "";
    const treeMatch = treeRecord.match(/^(\d{6}) ([A-Za-z]+) [0-9a-f]+\t/);
    if (!treeMatch) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: source is not present as a committed file at HEAD`,
      );
      continue;
    }
    const [, committedMode, committedType] = treeMatch;
    if (committedType !== "blob" || (committedMode !== "100644" && committedMode !== "100755")) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: committed source is not a regular file`,
      );
      continue;
    }

    const status = runGit(primaryRoot, ["status", "--porcelain=v1", "--", sourcePathspec], {
      allowFailure: true,
    });
    if (!status.ok) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: unable to verify whether the source is committed`,
      );
      continue;
    }
    if (status.stdout.trim()) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: source has uncommitted changes or is untracked; commit the intended template before creating a reproducible worktree`,
      );
      continue;
    }
    const content = committedFileContent(primaryRoot, entry.from);
    if (content === null) {
      warnings.push(
        `skipping copyFiles entry ${entry.from}: source is not present as a committed file at HEAD`,
      );
      continue;
    }
    writeFileAtomicBuffer(destination, content, parseInt(committedMode, 8) & 0o777);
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

export function quoteWindowsBatchCommand(value: string): string {
  assertNoWindowsLineBreaks(value, "setup executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new Error(`setup executable is unsafe to invoke through cmd.exe: ${value}`);
  }
  return `"${escapeWindowsPercent(value)}"`;
}

export function quoteWindowsBatchArgument(value: string): string {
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
  const executable = path.normalize(setup.executable);
  const commandLine = [
    quoteWindowsBatchCommand(executable),
    ...setup.args.map(quoteWindowsBatchArgument),
  ].join(" ");
  const comspec =
    Object.entries(env).find(([key]) => key.toLowerCase() === "comspec")?.[1] ?? "cmd.exe";
  return runManagedProcess({
    command: comspec,
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${commandLine}"`],
    cwd: worktreeDir,
    env,
    timeoutMs: setup.timeoutSeconds * 1000,
    windowsVerbatimArguments: true,
  });
}

function runOneSetupCommand(
  setup: SetupCommandConfig,
  worktreeDir: string,
  execution: "host" | "isolated" = "host",
  config?: FactoryConfig,
): void {
  if (execution === "isolated") {
    if (!config) throw new Error("isolated setup execution requires factory config");
    const isolated = executeIsolatedCommand(config, {
      command: setupCommandAsShellText(setup),
      worktreeDir,
      passEnv: setup.passEnv,
      timeoutSeconds: setup.timeoutSeconds,
    });
    const display = sanitizeProcessOutput(displaySetupCommand(setup));
    const result = isolated.result;
    if (result.error) {
      if (result.timedOut || result.errorCode === "ETIMEDOUT") {
        throw new Error(
          `isolated setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its runner was terminated`,
        );
      }
      throw new Error(
        `isolated setup command could not start in ${worktreeDir}: ${display}
${sanitizeProcessOutput(result.error.message)}`,
      );
    }
    if (result.timedOut) {
      throw new Error(
        `isolated setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its runner was terminated`,
      );
    }
    if (result.status !== 0) {
      const output = sanitizeProcessOutput(result.stderr || result.stdout || "");
      const exit =
        result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
      throw new Error(
        `isolated setup command failed in ${worktreeDir} (${exit}): ${display}
${output}`,
      );
    }
    return;
  }
  const env = buildSetupEnvironment(setup.passEnv);
  const timeoutMs = setup.timeoutSeconds * 1000;
  let result: ManagedProcessResult;
  if (setup.shellCommand !== undefined) {
    result = runManagedProcess({
      command: setup.shellCommand,
      args: [],
      cwd: worktreeDir,
      env,
      timeoutMs,
      shell: true,
    });
  } else {
    result = runManagedProcess({
      command: setup.executable,
      args: setup.args,
      cwd: worktreeDir,
      env,
      timeoutMs,
    });
    if (
      process.platform === "win32" &&
      (result.errorCode === "ENOENT" ||
        result.errorCode === "EINVAL" ||
        result.errorCode === "EFTYPE")
    ) {
      const resolution = resolveWindowsExecutable(setup.executable, worktreeDir, env);
      if (!resolution) {
        throw new Error(
          `setup command could not start in ${worktreeDir}: ${displaySetupCommand(setup)}
No executable matching ${setup.executable} was found in the worktree or PATH using PATHEXT.`,
        );
      }
      if (resolution.kind === "unsupported") {
        throw new Error(
          `setup command could not start in ${worktreeDir}: ${displaySetupCommand(setup)}
${resolution.extension} scripts are not launched implicitly on Windows; invoke the intended interpreter explicitly or use intentional shellCommand configuration.`,
        );
      }
      const resolvedSetup = { ...setup, executable: resolution.executable };
      result =
        resolution.kind === "batch"
          ? spawnWindowsBatchCommand(resolvedSetup, worktreeDir, env)
          : runManagedProcess({
              command: resolution.executable,
              args: setup.args,
              cwd: worktreeDir,
              env,
              timeoutMs,
            });
    }
  }

  const display = sanitizeProcessOutput(displaySetupCommand(setup));
  if (result.error) {
    if (result.timedOut || result.errorCode === "ETIMEDOUT") {
      throw new Error(
        `setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its process tree was terminated`,
      );
    }
    throw new Error(
      `setup command could not start in ${worktreeDir}: ${display}\n${sanitizeProcessOutput(result.error.message)}`,
    );
  }
  if (result.timedOut) {
    throw new Error(
      `setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its process tree was terminated`,
    );
  }
  if (result.status !== 0) {
    const output = sanitizeProcessOutput(result.stderr || result.stdout || "");
    const exit =
      result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
    throw new Error(`setup command failed in ${worktreeDir} (${exit}): ${display}\n${output}`);
  }
}

interface SetupRunProgress {
  completedKeys: ReadonlySet<string>;
  forceKeys: ReadonlySet<string>;
  onStart: (key: string) => void;
  onComplete: (key: string, display: string) => void;
}

function setupCommandKey(index: number, setup: SetupCommandConfig): string {
  return `${index}:${JSON.stringify(setup)}`;
}

function runConfiguredSetup(
  worktreeDir: string,
  config: FactoryConfig,
  policy: PrSetupDecision,
  progress?: SetupRunProgress,
  execution: "host" | "isolated" = "host",
): SetupResult {
  if (!policy.enabled) return { status: "skipped", reason: policy.reason, commands: [] };
  const commands: string[] = [];
  for (const [index, setup] of config.worktree.setupCommands.entries()) {
    const key = setupCommandKey(index, setup);
    if (progress?.completedKeys.has(key)) continue;
    if (!progress?.forceKeys.has(key) && !shouldRunSetupCommand(worktreeDir, setup)) continue;
    const display = displaySetupCommand(setup);
    progress?.onStart(key);
    runOneSetupCommand(setup, worktreeDir, execution, config);
    progress?.onComplete(key, display);
    commands.push(display);
  }
  return {
    status: commands.length > 0 ? "ran" : "skipped",
    reason: commands.length > 0 ? undefined : "no matching setup commands",
    commands,
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function prepareWorktree(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
  setupPolicy: PrSetupDecision = { enabled: true },
  warnings: string[] = [],
  execution: "host" | "isolated" = "host",
): SetupResult {
  const branch = getCurrentBranch(worktreeDir) ?? undefined;
  const branchOid = runGit(worktreeDir, ["rev-parse", "HEAD"], {
    allowFailure: true,
  }).stdout.trim();
  const baseRefName = refExists(
    worktreeDir,
    `refs/remotes/${config.provider.remote}/${config.baseBranch}`,
  )
    ? `${config.provider.remote}/${config.baseBranch}`
    : config.baseBranch;
  const baseOid = runGit(worktreeDir, ["merge-base", "HEAD", baseRefName], {
    allowFailure: true,
  }).stdout.trim();
  const copySourceOid = gitHead(primaryRoot);
  const priorPreparation = readWorktreeState(primaryRoot, worktreeDir);
  const stateCopiedFiles = uniqueStrings(priorPreparation?.copiedFiles ?? []);
  const stateSetupCommands = uniqueStrings(priorPreparation?.setupCommands ?? []);
  const provenanceSetupKeys = new Set(priorPreparation?.setupCommandKeys ?? []);
  const resumeIncomplete = priorPreparation !== null && !priorPreparation.setupComplete;
  const completedSetupKeys = new Set(resumeIncomplete ? provenanceSetupKeys : []);
  const forcedSetupKeys = new Set(
    resumeIncomplete && priorPreparation?.activeSetupCommandKey
      ? [priorPreparation.activeSetupCommandKey]
      : [],
  );
  const stateBase = {
    ...(branch ? { branch } : {}),
    ...(branchOid ? { branchOid } : {}),
    ...(baseOid ? { baseRef: baseRefName, baseOid } : {}),
    ...(copySourceOid ? { copySourceOid } : {}),
  };
  const writeState = (
    phase: WorktreePreparationState["phase"],
    copyComplete: boolean,
    setupComplete: boolean,
    activeSetupCommandKey?: string,
  ): void => {
    writeWorktreeState(primaryRoot, worktreeDir, {
      phase,
      copyComplete,
      setupComplete,
      copiedFiles: stateCopiedFiles,
      setupCommands: stateSetupCommands,
      setupCommandKeys: [...provenanceSetupKeys],
      ...(activeSetupCommandKey ? { activeSetupCommandKey } : {}),
      ...stateBase,
    });
  };

  writeState("created", false, false);
  writeState("copying", false, false);
  const copiedFiles = copyConfiguredFiles(primaryRoot, worktreeDir, config, warnings);
  stateCopiedFiles.push(...copiedFiles.filter((copied) => !stateCopiedFiles.includes(copied)));
  writeState("setup", true, false);
  const setup = runConfiguredSetup(
    worktreeDir,
    config,
    setupPolicy,
    {
      completedKeys: completedSetupKeys,
      forceKeys: forcedSetupKeys,
      onStart: (key) => {
        writeState("setup", true, false, key);
      },
      onComplete: (key, display) => {
        provenanceSetupKeys.add(key);
        if (!stateSetupCommands.includes(display)) stateSetupCommands.push(display);
        writeState("setup", true, false);
      },
    },
    execution,
  );
  writeWorktreeState(primaryRoot, worktreeDir, {
    phase: "prepared",
    copyComplete: true,
    setupComplete: true,
    copiedFiles: stateCopiedFiles,
    setupCommands: stateSetupCommands,
    setupCommandKeys: [...provenanceSetupKeys],
    setupStatus: setup.status,
    ...stateBase,
  });
  return setup;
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

function localIssueBranches(primaryRoot: string, issueNumber: number): string[] {
  const result = runGit(primaryRoot, ["for-each-ref", "--format=%(refname:short)", "refs/heads"], {
    allowFailure: true,
  });
  if (!result.ok) return [];
  const pattern = new RegExp(`^[^/]+/issue-${issueNumber}(?:-|$)`);
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => pattern.test(line))
    .sort();
}

function isIssueBranchForNumber(branch: string, issueNumber: number): boolean {
  return new RegExp(`^[^/]+/issue-${issueNumber}(?:-|$)`).test(branch);
}

function issueBranchOwnershipProblem(
  target: WorktreeTarget,
  branch: string,
  preparation: WorktreePreparationState | null,
): string | null {
  if (target.kind !== "issue") return null;
  if (preparation?.branch) {
    return branch === preparation.branch
      ? null
      : `worktree is on branch '${branch}', but factory preparation recorded '${preparation.branch}'`;
  }
  return isIssueBranchForNumber(branch, target.number)
    ? null
    : `worktree is on branch '${branch}', which does not match the factory issue-branch pattern for issue #${target.number}`;
}

function assertIssueBranchOwnership(
  target: WorktreeTarget,
  branch: string,
  preparation: WorktreePreparationState | null,
  action: string,
): void {
  const problem = issueBranchOwnershipProblem(target, branch, preparation);
  if (problem) {
    throw new FactoryError(
      "WORKTREE_STALE_METADATA",
      `${problem}; refusing to ${action} because that could affect an unrelated user branch. Clean or repair the worktree only after reviewing its branch state.`,
    );
  }
}

export interface WorktreeStatusResult {
  status: "status";
  kind: WorktreeKind;
  number: number;
  path: string;
  exists: boolean;
  registered: boolean;
  branch?: string;
  head?: string;
  dirty: boolean;
  locked: boolean;
  prunable: boolean;
  copyComplete?: boolean;
  setupComplete?: boolean;
  copiedFiles: string[];
  setupCommands: string[];
  branchOid?: string;
  baseOid?: string;
  copySourceOid?: string;
  ahead?: number;
  behind?: number;
  issues: string[];
  warnings: string[];
}

export interface RepairWorktreeResult {
  status: "repaired" | "unchanged";
  kind: WorktreeKind;
  number: number;
  path: string;
  actions: string[];
  warnings: string[];
  setup?: SetupResult;
}

export interface PruneWorktreesResult {
  status: "pruned" | "unchanged";
  actions: string[];
  paths: string[];
}

function gitHead(cwd: string): string | undefined {
  const head = runGit(cwd, ["rev-parse", "HEAD"], { allowFailure: true }).stdout.trim();
  return head || undefined;
}

function preferredBaseRef(primaryRoot: string, config: FactoryConfig): string {
  return refExists(primaryRoot, `refs/remotes/${config.provider.remote}/${config.baseBranch}`)
    ? `${config.provider.remote}/${config.baseBranch}`
    : config.baseBranch;
}

function worktreeStatusInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  const target = worktreeTarget(cwd, input, kind);
  const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  const exists = existsSync(target.worktreeDir);
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  const issues: string[] = [];
  const warnings: string[] = [];
  if (registered && !exists)
    issues.push("registered in git metadata but the working directory is missing");
  if (!registered && exists)
    issues.push("working directory exists but is not registered in git worktree metadata");
  if (registered?.prunable) {
    issues.push(
      `git marks the worktree prunable${registered.prunableReason ? `: ${registered.prunableReason}` : ""}`,
    );
  }
  if (registered?.locked) {
    warnings.push(
      `worktree is locked${registered.lockedReason ? `: ${registered.lockedReason}` : ""}`,
    );
  }
  if (!preparation && exists) issues.push("factory preparation state is missing or unreadable");
  if (preparation && (!preparation.copyComplete || !preparation.setupComplete)) {
    issues.push(
      "factory preparation did not complete; run worktree repair or clean and recreate the worktree",
    );
  }

  let dirty = false;
  let branch: string | undefined;
  let head: string | undefined = registered?.head;
  if (exists && registered) {
    branch = getCurrentBranch(target.worktreeDir) ?? undefined;
    head ??= gitHead(target.worktreeDir);
    dirty = Boolean(
      runGit(target.worktreeDir, ["status", "--porcelain=v1"], {
        allowFailure: true,
      }).stdout.trim(),
    );
    if (dirty) warnings.push("worktree has uncommitted changes");
    if (branch && kind === "issue") {
      const problem = issueBranchOwnershipProblem(target, branch, preparation);
      if (problem) issues.push(problem);
    }
    if (preparation?.branchOid && head && preparation.branchOid !== head) {
      warnings.push("HEAD has moved since factory preparation completed");
    }
  }

  let ahead: number | undefined;
  let behind: number | undefined;
  if (exists && registered && head) {
    const base = preferredBaseRef(target.primaryRoot, target.config);
    const counts = runGit(
      target.worktreeDir,
      ["rev-list", "--left-right", "--count", `${base}...HEAD`],
      {
        allowFailure: true,
      },
    );
    if (counts.ok) {
      const [left, right] = counts.stdout.trim().split(/\s+/).map(Number);
      if (Number.isFinite(left) && Number.isFinite(right)) {
        behind = left;
        ahead = right;
      }
    }
  }

  return {
    status: "status",
    kind,
    number: target.number,
    path: target.worktreeDir,
    exists,
    registered: Boolean(registered),
    ...(branch || registered?.branch ? { branch: branch ?? registered?.branch ?? "" } : {}),
    ...(head ? { head } : {}),
    dirty,
    locked: registered?.locked ?? false,
    prunable: registered?.prunable ?? false,
    ...(preparation
      ? {
          copyComplete: preparation.copyComplete,
          setupComplete: preparation.setupComplete,
          copiedFiles: preparation.copiedFiles,
          setupCommands: preparation.setupCommands,
          ...(preparation.branchOid ? { branchOid: preparation.branchOid } : {}),
          ...(preparation.baseOid ? { baseOid: preparation.baseOid } : {}),
          ...(preparation.copySourceOid ? { copySourceOid: preparation.copySourceOid } : {}),
        }
      : { copiedFiles: [], setupCommands: [] }),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
    issues,
    warnings,
  };
}

export function worktreeStatus(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): WorktreeStatusResult {
  const target = worktreeTarget(cwd, input, kind);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    worktreeStatusInternal(cwd, input, kind),
  );
}

function repairWorktreeInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): RepairWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  const result: RepairWorktreeResult = {
    status: "unchanged",
    kind,
    number: target.number,
    path: target.worktreeDir,
    actions: [],
    warnings: [],
  };
  const markRepaired = (): void => {
    result.status = "repaired";
  };
  let registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  const exists = existsSync(target.worktreeDir);

  if (registered && !exists) {
    runGit(target.primaryRoot, ["worktree", "remove", "--force", target.worktreeDir]);
    rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
    result.actions.push("removed stale git worktree registration");
    markRepaired();
    return result;
  }

  if (registered?.prunable && exists) {
    runGit(target.primaryRoot, ["worktree", "repair", target.worktreeDir], { allowFailure: true });
    registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (!registered || registered.prunable) {
      throw new Error(
        `cannot repair stale git metadata for ${target.worktreeDir} automatically. The directory still exists and may contain user work; inspect it, then use worktree clean --force only if removing it is intentional.`,
      );
    }
    result.actions.push("repaired stale git worktree metadata");
    markRepaired();
  }

  if (!registered && exists) {
    const gitMarker = path.join(target.worktreeDir, ".git");
    if (!existsSync(gitMarker)) {
      throw new Error(
        `cannot repair ${target.worktreeDir}: directory exists but is not a git worktree; refusing to adopt or remove unmanaged content`,
      );
    }
    runGit(target.primaryRoot, ["worktree", "repair", target.worktreeDir], { allowFailure: true });
    registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (!registered) {
      throw new Error(
        `cannot repair ${target.worktreeDir}: git did not recognize it as a worktree for this repository; inspect it manually or remove it before recreating`,
      );
    }
    result.actions.push("repaired git worktree registration");
    markRepaired();
  }

  if (!exists && !registered) {
    if (existsSync(worktreeStatePath(target.primaryRoot, target.worktreeDir))) {
      rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
      result.actions.push("removed orphaned factory preparation state");
      markRepaired();
    }
    return result;
  }

  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  const currentBranch = getCurrentBranch(target.worktreeDir);
  if (kind === "issue" && currentBranch) {
    assertIssueBranchOwnership(target, currentBranch, preparation, "repair this worktree");
  }
  if (!preparation || !preparation.copyComplete || !preparation.setupComplete) {
    result.warnings.push(
      "factory preparation is incomplete; rerunning copy/setup recovery explicitly",
    );
    if (kind === "issue") {
      const warnings: string[] = [];
      result.setup = prepareWorktree(
        target.primaryRoot,
        target.worktreeDir,
        target.config,
        { enabled: true },
        warnings,
      );
      result.warnings.push(...warnings);
    } else {
      const active = createPrWorktreeInternal(cwd, input, {});
      if (active.setup) result.setup = active.setup;
      result.warnings.push(...active.warnings);
    }
    result.actions.push("completed interrupted copy/setup preparation");
    markRepaired();
  }
  return result;
}

export function repairWorktree(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): RepairWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    repairWorktreeInternal(cwd, input, kind),
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function factoryNamePattern(template: string, repoName: string): RegExp {
  const escaped = escapeRegExp(template)
    .replaceAll(escapeRegExp("{repo}"), () => escapeRegExp(repoName))
    .replaceAll(escapeRegExp("{number}"), "\\d+");
  return new RegExp(`^${escaped}$`);
}

function factoryOwnedWorktreePath(
  candidate: string,
  primaryRoot: string,
  config: FactoryConfig,
): boolean {
  const parentDir = path.resolve(primaryRoot, config.layout.worktreeParent);
  if (realPathSafe(path.dirname(path.resolve(candidate))) !== realPathSafe(parentDir)) return false;
  const base = path.basename(candidate);
  const repoName = path.basename(primaryRoot);
  return (
    factoryNamePattern(config.layout.issueName, repoName).test(base) ||
    factoryNamePattern(config.layout.prName, repoName).test(base)
  );
}

function pruneWorktreesInternal(cwd: string): PruneWorktreesResult {
  const { primaryRoot, config } = repoContext(cwd);
  const candidates = listWorktrees(primaryRoot).filter(
    (worktree) =>
      realPathSafe(worktree.path) !== realPathSafe(primaryRoot) &&
      factoryOwnedWorktreePath(worktree.path, primaryRoot, config) &&
      !existsSync(worktree.path),
  );
  const result: PruneWorktreesResult = { status: "unchanged", actions: [], paths: [] };
  for (const candidate of candidates) {
    runGit(primaryRoot, ["worktree", "remove", "--force", candidate.path], { allowFailure: true });
    if (!findRegisteredWorktree(primaryRoot, candidate.path)) {
      result.paths.push(candidate.path);
      result.actions.push(`removed stale worktree registration: ${candidate.path}`);
    }
  }
  const stateDir = path.join(primaryRoot, ".factory", "worktree-state");
  if (existsSync(stateDir)) {
    for (const file of readdirSync(stateDir)) {
      if (!file.endsWith(".json")) continue;
      const absolute = path.join(stateDir, file);
      try {
        const parsed = JSON.parse(readFileSync(absolute, "utf8")) as { path?: unknown };
        if (
          typeof parsed.path === "string" &&
          factoryOwnedWorktreePath(parsed.path, primaryRoot, config) &&
          !existsSync(parsed.path) &&
          !findRegisteredWorktree(primaryRoot, parsed.path)
        ) {
          rmSync(absolute, { force: true });
          result.actions.push(`removed orphaned preparation state: ${parsed.path}`);
        }
      } catch {
        rmSync(absolute, { force: true });
        result.actions.push(`removed unreadable preparation state file: ${file}`);
      }
    }
  }
  if (result.actions.length > 0) result.status = "pruned";
  return result;
}

export function pruneFactoryWorktrees(cwd: string): PruneWorktreesResult {
  const { primaryRoot } = repoContext(cwd);
  return withFactoryLock(primaryRoot, "mutation", () => pruneWorktreesInternal(cwd));
}

export interface CreateIssueWorktreeOptions {
  noFetch?: boolean;
  reuseBranch?: boolean;
}

function createIssueWorktreeInternal(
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
  if (config.security.lifecycleMode === "strict") {
    const lifecycle = loadIssueLifecycleInspection(primaryRoot, target.number, config);
    assertIssueImplementationAllowed(lifecycle);
    metadata = {
      ...(lifecycle.issue.title ? { title: lifecycle.issue.title } : {}),
      labels: lifecycle.issue.labels,
    };
  } else if (!slugInput || !prefixInput) {
    const issueMetadata = getIssueMetadata(primaryRoot, target.number, config.provider.remote);
    metadata = issueMetadata.metadata;
    warnings.push(...issueMetadata.warnings);
  }
  const slug = slugify(slugInput ?? metadata.title ?? "work") || "work";
  const prefix = prefixInput ?? branchTypeFromLabels(metadata.labels);
  let branch = issueBranchName(target.number, slug, prefix);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    const currentBranch = getCurrentBranch(worktreeDir);
    if (currentBranch !== branch) {
      throw new Error(
        `existing worktree for issue #${target.number} is on branch '${currentBranch || "unknown"}', expected '${branch}'. Clean it and recreate the worktree instead of reusing ambiguous state.`,
      );
    }
    const priorPreparation = readWorktreeState(primaryRoot, worktreeDir);
    const currentHead = gitHead(worktreeDir);
    if (!priorPreparation) {
      warnings.push(
        "factory preparation provenance is missing or unreadable; copy/setup state will be rebuilt before reuse",
      );
    } else if (
      priorPreparation.branchOid &&
      currentHead &&
      priorPreparation.branchOid !== currentHead &&
      !isAncestor(worktreeDir, priorPreparation.branchOid, currentHead)
    ) {
      warnings.push(
        `branch '${branch}' is not a fast-forward of the OID recorded during factory preparation; it may have been reset or rebased outside this worktree. Inspect it before relying on reused state.`,
      );
    }
    const setup = prepareWorktree(primaryRoot, worktreeDir, config, { enabled: true }, warnings);
    return activeWorktreeResult(target, "reused", currentBranch, setup, warnings);
  }

  const staleRegistration = findRegisteredWorktree(primaryRoot, worktreeDir);
  if (staleRegistration) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir]);
  }

  const canonicalCheckedOut = findWorktreeForBranch(primaryRoot, branch);
  if (canonicalCheckedOut) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${canonicalCheckedOut}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const canonicalBranchExists = refExists(primaryRoot, `refs/heads/${branch}`);
  const issueBranches = localIssueBranches(primaryRoot, target.number);
  const alternateBranches = issueBranches.filter((candidate) => candidate !== branch);
  if (canonicalBranchExists && options.reuseBranch !== true) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `branch '${branch}' already exists but is not checked out at ${worktreeDir}; refusing to reuse it implicitly. ` +
        `Inspect it with 'git log ${config.baseBranch}..${branch}', delete it with 'git branch -D ${branch}' if abandoned, or rerun with --reuse-branch to continue it intentionally.`,
    );
  }
  if (!canonicalBranchExists && alternateBranches.length > 0) {
    if (options.reuseBranch !== true) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `existing branch(es) for issue #${target.number} do not match the canonical branch '${branch}': ${alternateBranches.join(", ")}. ` +
          `This usually means issue metadata was unavailable or changed when the branch was created. Delete/rename the stale branch or rerun with --reuse-branch to reuse it intentionally.`,
      );
    }
    if (alternateBranches.length > 1) {
      throw new FactoryError(
        "WORKTREE_BRANCH_EXISTS",
        `multiple existing branches match issue #${target.number}: ${alternateBranches.join(", ")}; refusing to choose one implicitly`,
      );
    }
    branch = alternateBranches[0]!;
    warnings.push(
      `reusing existing non-canonical issue branch '${branch}' because --reuse-branch was explicit`,
    );
  } else if (canonicalBranchExists) {
    warnings.push(`reusing existing issue branch '${branch}' because --reuse-branch was explicit`);
  }

  const existingWorktree = findWorktreeForBranch(primaryRoot, branch);
  if (existingWorktree) {
    throw new Error(
      `branch '${branch}' is already checked out in worktree: ${existingWorktree}\nSwitch that checkout back to '${config.baseBranch}' or reuse/remove it first.`,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  warnings.push(...selectedBaseRef.warnings);
  if (!selectedBaseRef.exists) {
    throw new Error(
      `configured base branch '${config.baseBranch}' was not found locally or at '${config.provider.remote}/${config.baseBranch}'; fix baseBranch/provider.remote or fetch the repository before creating a worktree`,
    );
  }
  const branchExistedBeforeCreate = refExists(primaryRoot, `refs/heads/${branch}`);
  if (branchExistedBeforeCreate) {
    runGit(primaryRoot, ["worktree", "add", worktreeDir, branch]);
  } else {
    runGit(primaryRoot, ["worktree", "add", "-b", branch, worktreeDir, selectedBaseRef.ref]);
  }

  const branchOidAtCreation = runGit(primaryRoot, ["rev-parse", branch], {
    allowFailure: true,
  }).stdout.trim();

  let setup: SetupResult;
  try {
    setup = prepareWorktree(primaryRoot, worktreeDir, config, { enabled: true }, warnings);
  } catch (error) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    const branchOidAfterFailure = runGit(primaryRoot, ["rev-parse", branch], {
      allowFailure: true,
    }).stdout.trim();
    if (
      !branchExistedBeforeCreate &&
      branchOidAtCreation &&
      branchOidAfterFailure === branchOidAtCreation
    ) {
      runGit(primaryRoot, ["branch", "-D", branch], { allowFailure: true });
    }
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw error;
  }
  return activeWorktreeResult(target, "created", branch, setup, warnings);
}

export function createIssueWorktree(
  cwd: string,
  issueInput: string,
  slugInput?: string,
  prefixInput?: string,
  options: CreateIssueWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    createIssueWorktreeInternal(cwd, issueInput, slugInput, prefixInput, options),
  );
}

export interface CleanWorktreeOptions {
  force?: boolean;
  ifExists?: boolean;
  deleteBranch?: boolean;
}

function deleteIssueBranchAfterRemoval(
  target: WorktreeTarget,
  branch: string | undefined,
  options: CleanWorktreeOptions,
): string | undefined {
  if (
    options.deleteBranch !== true ||
    target.kind !== "issue" ||
    !branch ||
    branch === target.config.baseBranch ||
    !refExists(target.primaryRoot, `refs/heads/${branch}`)
  ) {
    return undefined;
  }
  const deleteMode = options.force === true ? "-D" : "-d";
  const deleted = runGit(target.primaryRoot, ["branch", deleteMode, branch], {
    allowFailure: true,
  });
  if (!deleted.ok) {
    throw new FactoryError(
      "WORKTREE_BRANCH_EXISTS",
      `worktree was removed, but branch '${branch}' was not deleted: ${sanitizeProcessOutput(deleted.stderr || deleted.stdout, 400)}. ` +
        `Inspect it with 'git log ${target.config.baseBranch}..${branch}'; use --force with --delete-branch only if its commits are intentionally abandoned.`,
    );
  }
  return branch;
}

function cleanWorktreeInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  if (!existsSync(target.worktreeDir)) {
    const registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (registered) {
      const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
      if (options.deleteBranch === true && registered.branch) {
        assertIssueBranchOwnership(
          target,
          registered.branch,
          preparation,
          "delete its recorded branch",
        );
      }
      runGit(target.primaryRoot, ["worktree", "remove", "--force", target.worktreeDir]);
      const deletedBranch = deleteIssueBranchAfterRemoval(target, registered.branch, options);
      rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
      return {
        status: "removed",
        kind,
        number: target.number,
        path: target.worktreeDir,
        ...(deletedBranch ? { deletedBranch } : {}),
      };
    }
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
  const branchBeforeRemoval =
    getCurrentBranch(target.worktreeDir) ??
    findRegisteredWorktree(target.primaryRoot, target.worktreeDir)?.branch;
  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  if (options.deleteBranch === true && branchBeforeRemoval) {
    assertIssueBranchOwnership(
      target,
      branchBeforeRemoval,
      preparation,
      "delete its checked-out branch",
    );
  }
  runGit(
    target.primaryRoot,
    ["worktree", "remove", ...(options.force === true ? ["--force"] : []), target.worktreeDir],
    { allowFailure: false },
  );
  const deletedBranch = deleteIssueBranchAfterRemoval(target, branchBeforeRemoval, options);
  rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
  return {
    status: "removed",
    kind,
    number: target.number,
    path: target.worktreeDir,
    ...(deletedBranch ? { deletedBranch } : {}),
  };
}

export function cleanIssueWorktree(
  cwd: string,
  issueInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, issueInput, "issue");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    cleanWorktreeInternal(cwd, issueInput, "issue", options),
  );
}

export interface CreatePrWorktreeOptions {
  allowUntrusted?: boolean;
  allowControlPlaneChanges?: boolean;
  noFetch?: boolean;
}

function prApprovalFailure(
  prNumber: number,
  exceptionKinds: PrExceptionKind[],
  problems: string[] = [],
): FactoryError {
  const detail = problems.length > 0 ? ` ${problems.join("; ")}.` : "";
  return new FactoryError(
    "PR_APPROVAL_REQUIRED",
    `PR #${prNumber} requires explicit operator approval for ${exceptionKinds.join(" and ")} changes.${detail} A human operator must review the PR metadata and create approval through the factory approval command before checkout or execution.`,
  );
}

function assertPrCheckoutAllowed(
  config: FactoryConfig,
  metadata: PrMetadata,
  prNumber: number,
  options: CreatePrWorktreeOptions,
  primaryRoot: string,
): void {
  const artifactMode = config.security.prExceptionMode === "artifact";
  if (
    artifactMode &&
    (options.allowUntrusted === true || options.allowControlPlaneChanges === true)
  ) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      "direct PR exception flags are disabled by secure configuration; a human operator must create a local approval artifact instead",
    );
  }

  const legacyMode = config.security.prExceptionMode === "legacy-flags";
  const decision = evaluatePrCheckout(
    config,
    {
      ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
    },
    {
      allowUntrusted: legacyMode && options.allowUntrusted === true,
    },
  );
  if (!decision.enabled && decision.reason === "prCheckout is never") {
    throw new FactoryError(
      "PR_TRUST_REFUSED",
      `PR #${prNumber} checkout refused: ${decision.reason}. Enable PR checkout intentionally in trusted project configuration if this repository supports PR worktrees.`,
    );
  }

  const requiredExceptions: PrExceptionKind[] = [];
  if (!decision.enabled) requiredExceptions.push("untrusted");
  const paths = prMetadataPaths(metadata);
  const controlPlanePaths = findControlPlanePaths(paths);
  if (metadata.filesIncomplete || controlPlanePaths.length > 0)
    requiredExceptions.push("control-plane");

  if (legacyMode) {
    if (
      requiredExceptions.includes("untrusted") &&
      options.allowUntrusted !== true &&
      !decision.enabled
    ) {
      throw new FactoryError(
        "PR_TRUST_REFUSED",
        `PR #${prNumber} checkout refused: ${decision.reason}. A human operator must intentionally trust this author or approve this exception.`,
      );
    }
    if (requiredExceptions.includes("control-plane") && options.allowControlPlaneChanges !== true) {
      const reason = metadata.filesIncomplete
        ? "the changed-file list is incomplete; control-plane changes cannot be ruled out"
        : `it modifies agent/control-plane files:\n${controlPlanePaths
            .map((file) => `- ${sanitizeProcessOutput(file, 500)}`)
            .join("\n")}`;
      throw new FactoryError(
        "CONTROL_PLANE_REFUSED",
        `PR #${prNumber} checkout refused because ${reason}. Explicit operator approval is required.`,
      );
    }
    return;
  }

  if (requiredExceptions.length === 0) return;
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} requires operator approval, but the repository remote could not be resolved safely`,
    );
  }
  const match = findMatchingPrApproval(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: requiredExceptions,
  });
  if (!match.approved) {
    throw prApprovalFailure(prNumber, requiredExceptions, match.problems);
  }
}
function quoteGitConfigParameter(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function gitConfigOverrideEnv(entries: Record<string, string>): NodeJS.ProcessEnv {
  // Start from a sanitized base so ambient GIT_* variables (including a hostile
  // GIT_CONFIG_PARAMETERS) cannot redirect or inject config into worktree git operations.
  const env: NodeJS.ProcessEnv = sanitizeGitEnvironment(process.env);
  const keys = Object.keys(entries);
  env.GIT_CONFIG_COUNT = String(keys.length);
  keys.forEach((key, index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = entries[key];
  });
  env.GIT_CONFIG_PARAMETERS = keys
    .map((key) => `${quoteGitConfigParameter(key)}=${quoteGitConfigParameter(entries[key]!)}`)
    .join(" ");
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

function assertPrGitFileStable(worktreeDir: string, expected: Buffer, prNumber: number): void {
  if (!worktreeGitFileMatches(worktreeDir, expected)) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR-controlled preparation altered the .git metadata file in ${worktreeDir} for PR #${prNumber}; the worktree is unsafe. Clean it and report the behavior rather than reusing it.`,
    );
  }
}

function assertPrHeadMatches(
  worktreeDir: string,
  expectedOid: string,
  prNumber: number,
  env?: NodeJS.ProcessEnv,
): void {
  const actualOid = runGit(worktreeDir, ["rev-parse", "HEAD"], { env }).stdout.trim();
  if (actualOid.toLowerCase() !== expectedOid.toLowerCase()) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `worktree HEAD ${actualOid} does not match PR #${prNumber} head ${expectedOid}; the worktree is stale or ambiguous. Clean and recreate it rather than reusing it.`,
    );
  }
}

function createPrWorktreeInternal(
  cwd: string,
  prInput: string,
  options: CreatePrWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  if (options.noFetch) {
    target.config = {
      ...target.config,
      provider: { ...target.config.provider, fetch: false },
    };
  }
  const { primaryRoot, config, worktreeDir } = target;
  const metadata = fetchPrMetadata(primaryRoot, target.number, config.provider.remote);
  assertPrCheckoutAllowed(config, metadata, target.number, options, primaryRoot);
  const setupPolicy = evaluatePrSetup(config, {
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
  });
  const prExecution =
    config.security.prExecutionMode === "isolated" ? ("isolated" as const) : ("host" as const);
  if (setupPolicy.enabled && prExecution === "isolated") assertIsolationConfigured(config);
  assertSafeHooksPathForPr(primaryRoot, worktreeDir);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
    const gitFileBeforePreparation = readWorktreeGitFile(worktreeDir);
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    const reuseWarnings: string[] = [];
    const preparation = readWorktreeState(primaryRoot, worktreeDir);
    if (preparation?.copyComplete && preparation.setupComplete) {
      const setup: SetupResult = {
        status: "skipped",
        reason: "PR worktree preparation already completed",
        commands: [],
      };
      return activeWorktreeResult(
        target,
        "reused",
        getCurrentBranch(worktreeDir),
        setup,
        reuseWarnings,
      );
    }

    const prPrepareConfig = setupPolicy.enabled ? config : configWithoutCopyFiles(config);
    reuseWarnings.push(
      "existing PR worktree preparation is incomplete or unrecorded; resuming preparation",
    );
    const setup = prepareWorktree(
      primaryRoot,
      worktreeDir,
      prPrepareConfig,
      setupPolicy,
      reuseWarnings,
      prExecution,
    );
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    assertPrGitFileStable(worktreeDir, gitFileBeforePreparation, target.number);
    return activeWorktreeResult(
      target,
      "reused",
      getCurrentBranch(worktreeDir),
      setup,
      reuseWarnings,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  if (!selectedBaseRef.exists) {
    throw new Error(
      `configured base branch '${config.baseBranch}' was not found locally or at '${config.provider.remote}/${config.baseBranch}'; fix baseBranch/provider.remote or fetch the repository before creating a PR worktree`,
    );
  }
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

  const gitFileBeforePreparation = readWorktreeGitFile(worktreeDir);
  const freshMetadata = fetchPrMetadata(primaryRoot, target.number, config.provider.remote);
  if (
    freshMetadata.headRefOid.toLowerCase() !== metadata.headRefOid.toLowerCase() ||
    freshMetadata.baseRefOid.toLowerCase() !== metadata.baseRefOid.toLowerCase()
  ) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${target.number} metadata changed while checkout was being prepared; the prior approval no longer applies and a human operator must re-review it`,
    );
  }
  const prPrepareConfig = setupPolicy.enabled ? config : configWithoutCopyFiles(config);
  let setup: SetupResult;
  try {
    setup = prepareWorktree(
      primaryRoot,
      worktreeDir,
      prPrepareConfig,
      setupPolicy,
      prWarnings,
      prExecution,
    );
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    assertPrGitFileStable(worktreeDir, gitFileBeforePreparation, target.number);
  } catch (error) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw error;
  }

  return activeWorktreeResult(target, "created", getCurrentBranch(worktreeDir), setup, prWarnings);
}

export function createPrWorktree(
  cwd: string,
  prInput: string,
  options: CreatePrWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    createPrWorktreeInternal(cwd, prInput, options),
  );
}

export function cleanPrWorktree(
  cwd: string,
  prInput: string,
  options: CleanWorktreeOptions = {},
): RemovedWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    cleanWorktreeInternal(cwd, prInput, "pr", options),
  );
}
