import { execFileSync } from "node:child_process";
import { FactoryError } from "./errors.js";
import { inferCliPrefix } from "./cli-invocation.js";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { type FactoryConfig, type SetupCommandConfig } from "./config.js";
import { ensureNoSymlinkPath } from "./fs-safety.js";
import { getCurrentBranch, resolveInside, runGit, sanitizeGitEnvironment } from "./git.js";
import { executeIsolatedCommand, setupCommandAsShellText } from "./isolation.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { buildSetupEnvironment } from "./process-env.js";
import { type ManagedProcessResult, runManagedProcess } from "./setup-process.js";
import { type PrSetupDecision } from "./trust.js";
import { resolveWindowsExecutable } from "./windows-executable.js";
import { selectPathScopes } from "./path-scopes.js";
import { changedWorktreePathsSinceBase } from "./worktree-mutation.js";
import { readWorktreeState, writeFileAtomicBuffer, writeWorktreeState } from "./worktree-state.js";
import { gitHead, refExists } from "./worktree-target.js";
import {
  ActiveWorktreeResult,
  SetupResult,
  SetupRunProgress,
  WorktreePreparationState,
  WorktreeTarget,
} from "./worktree-types.js";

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

export function configWithoutCopyFiles(config: FactoryConfig): FactoryConfig {
  return {
    ...config,
    worktree: { ...config.worktree, copyFiles: [] },
  };
}

/**
 * Symlink-safe existence check for setup gating. Following symlinks here
 * would let checkout content weaponize the gate in either direction, so a
 * symlink anywhere in the path (including the leaf) is reported distinctly
 * and both gate directions fail closed by skipping the setup command.
 */
function setupGateExists(worktreeDir: string, relativePath: string): boolean | "symlink" {
  try {
    ensureNoSymlinkPath(worktreeDir, relativePath);
  } catch {
    return "symlink";
  }
  try {
    lstatSync(resolveInside(worktreeDir, relativePath));
    return true;
  } catch {
    return false;
  }
}

function shouldRunSetupCommand(worktreeDir: string, command: SetupCommandConfig): boolean {
  if (command.ifFileExists && setupGateExists(worktreeDir, command.ifFileExists) !== true)
    return false;
  if (command.ifMissing && setupGateExists(worktreeDir, command.ifMissing) !== false) return false;
  return true;
}

function displaySetupCommand(setup: SetupCommandConfig): string {
  if (setup.shellCommand !== undefined) return setup.shellCommand;
  return [setup.executable, ...setup.args].join(" ");
}

function assertNoWindowsLineBreaks(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `${field} cannot contain line breaks when invoked through cmd.exe`,
    );
  }
}

function escapeWindowsPercent(value: string): string {
  return value.replace(/%/g, "%%cd:~,%");
}

export function quoteWindowsBatchCommand(value: string): string {
  assertNoWindowsLineBreaks(value, "setup executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `setup executable is unsafe to invoke through cmd.exe: ${value}`,
    );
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
    // Deliberate programmer invariant, not user input: callers only select isolated
    // execution when factory config is present, so this is unreachable in shipped paths.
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
        throw new FactoryError(
          "SETUP_FAILED",
          `isolated setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its runner was terminated`,
        );
      }
      throw new FactoryError(
        "SETUP_FAILED",
        `isolated setup command could not start in ${worktreeDir}: ${display}
${sanitizeProcessOutput(result.error.message)}`,
      );
    }
    if (result.timedOut) {
      throw new FactoryError(
        "SETUP_FAILED",
        `isolated setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its runner was terminated`,
      );
    }
    if (result.status !== 0) {
      const output = sanitizeProcessOutput(result.stderr || result.stdout || "");
      const exit =
        result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
      throw new FactoryError(
        "SETUP_FAILED",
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
  } else if (process.platform === "win32") {
    // Resolve before CreateProcess ever runs. Windows searches the process
    // working directory ahead of PATH for bare names, so waiting for the
    // direct spawn to fail would already have given a malicious worktree the
    // opportunity to execute npm.exe/git.exe/gh.exe or a local setup shim.
    const resolution = resolveWindowsExecutable(setup.executable, worktreeDir, env);
    if (!resolution) {
      throw new FactoryError(
        "SETUP_FAILED",
        `setup command could not start in ${worktreeDir}: ${displaySetupCommand(setup)}
No executable matching ${setup.executable} was found using PATHEXT. Bare command names are resolved only from PATH; use an explicit relative path such as ./setup.cmd for repository-local scripts.`,
      );
    }
    if (resolution.kind === "unsupported") {
      throw new FactoryError(
        "SETUP_FAILED",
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
  } else {
    result = runManagedProcess({
      command: setup.executable,
      args: setup.args,
      cwd: worktreeDir,
      env,
      timeoutMs,
    });
  }

  const display = sanitizeProcessOutput(displaySetupCommand(setup));
  if (result.error) {
    if (result.timedOut || result.errorCode === "ETIMEDOUT") {
      throw new FactoryError(
        "SETUP_FAILED",
        `setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its process tree was terminated`,
      );
    }
    throw new FactoryError(
      "SETUP_FAILED",
      `setup command could not start in ${worktreeDir}: ${display}\n${sanitizeProcessOutput(result.error.message)}`,
    );
  }
  if (result.timedOut) {
    throw new FactoryError(
      "SETUP_FAILED",
      `setup command timed out after ${setup.timeoutSeconds}s in ${worktreeDir}: ${display}; its process tree was terminated`,
    );
  }
  if (result.status !== 0) {
    const output = sanitizeProcessOutput(result.stderr || result.stdout || "");
    const exit =
      result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
    throw new FactoryError(
      "SETUP_FAILED",
      `setup command failed in ${worktreeDir} (${exit}): ${display}\n${output}`,
    );
  }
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
  baseRef?: string,
): SetupResult {
  if (!policy.enabled) return { status: "skipped", reason: policy.reason, commands: [] };
  const entries: Array<{ key: string; setup: SetupCommandConfig }> =
    config.worktree.setupCommands.map((setup, index) => ({
      key: setupCommandKey(index, setup),
      setup,
    }));
  if (Object.keys(config.pathScopes).length > 0 && baseRef) {
    const selection = selectPathScopes(
      config.pathScopes,
      changedWorktreePathsSinceBase(worktreeDir, baseRef),
    );
    for (const match of selection.scopes) {
      for (const [index, setup] of match.scope.setupCommands.entries()) {
        entries.push({
          key: `pathScope:${match.prefix}:${index}:${JSON.stringify(setup)}`,
          setup,
        });
      }
    }
  }
  const commands: string[] = [];
  for (const { key, setup } of entries) {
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

export function prepareWorktree(
  primaryRoot: string,
  worktreeDir: string,
  config: FactoryConfig,
  setupPolicy: PrSetupDecision = { enabled: true },
  warnings: string[] = [],
  execution: "host" | "isolated" = "host",
): SetupResult {
  const branch = getCurrentBranch(worktreeDir) || undefined;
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
    baseRefName,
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

export function activeWorktreeResult(
  target: WorktreeTarget,
  status: ActiveWorktreeResult["status"],
  branch: string | undefined,
  setup: SetupResult,
  warnings: string[] = [],
): ActiveWorktreeResult {
  const skill = target.kind === "pr" ? ("factory-triage" as const) : ("factory-run" as const);
  const cliPrefix = inferCliPrefix(target.primaryRoot);
  const cleanupCommand =
    target.kind === "pr"
      ? `${cliPrefix} worktree clean --pr ${target.number}`
      : `${cliPrefix} worktree clean ${target.number}`;
  const contractReference =
    (target.config.installMode ?? "vendored") === "linked"
      ? `the output of \`${cliPrefix} context\``
      : "`.factory/context.md`";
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
      instruction: `Invoke the ${skill} workflow for ${target.kind} #${target.number} using your configured agent host; see ${contractReference} for host-specific invocation.`,
    },
    cleanupCommand,
    warnings,
  };
}
