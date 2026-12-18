import { randomUUID } from "node:crypto";
import { accessSync, mkdtempSync, rmSync, statSync, writeFileSync, constants } from "node:fs";
import path from "node:path";
import type { FactoryConfig, IsolationConfig, SetupCommandConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import { runCommand } from "./git.js";
import { buildSetupEnvironment } from "./process-env.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";
import { resolveWindowsExecutable } from "./windows-executable.js";
import { readWorktreeGitFile } from "./worktree-gitfile.js";

export interface IsolationExecutionRequest {
  command: string;
  worktreeDir: string;
  passEnv?: string[];
  timeoutSeconds?: number;
}

export interface IsolationExecutionResult {
  provider: "docker" | "podman" | "custom";
  command: string;
  result: ManagedProcessResult;
}

function csvMountField(key: string, value: string): string {
  return `"${key}=${value.replaceAll('"', '""')}"`;
}

function quotePosixShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function setupCommandAsShellText(setup: SetupCommandConfig): string {
  if (setup.shellCommand !== undefined) return setup.shellCommand;
  return [setup.executable, ...setup.args].map(quotePosixShell).join(" ");
}

export function isolationUnavailable(config: FactoryConfig, detail: string): FactoryError {
  return new FactoryError(
    "ISOLATION_UNAVAILABLE",
    `${detail}. Dynamic PR execution is disabled until isolation.provider and its runner are configured explicitly; do not run it on the host unless security.prExecutionMode is intentionally changed by the operator.`,
  );
}

function providerUnavailable(
  config: FactoryConfig,
  provider: string,
  detail: string,
): FactoryError {
  return isolationUnavailable(
    config,
    `configured isolation provider '${provider}' is unavailable: ${detail}`,
  );
}

function neutralRunnerCwd(): string {
  // Runner lookup must not depend on the potentially hostile PR worktree. The
  // filesystem root exists on both POSIX and Windows and is not a project-controlled
  // working directory in normal installations.
  return path.parse(process.cwd()).root;
}

function ensureContainerImage(provider: "docker" | "podman", isolation: IsolationConfig): void {
  const cwd = neutralRunnerCwd();
  const inspect = runCommand(provider, ["image", "inspect", isolation.image], cwd, {
    allowFailure: true,
  });
  if (inspect.ok) return;
  if (isolation.pull === "never") {
    throw new FactoryError(
      "ISOLATION_UNAVAILABLE",
      `configured isolation image '${isolation.image}' is not available locally and isolation.pull is never`,
    );
  }
  runCommand(provider, ["pull", isolation.image], cwd, { timeoutMs: 10 * 60 * 1000 });
}

function cleanupContainer(provider: "docker" | "podman", name: string): void {
  try {
    runCommand(provider, ["rm", "-f", name], neutralRunnerCwd(), {
      allowFailure: true,
      timeoutMs: 15_000,
    });
  } catch {
    // Best effort only; the command result already records verification failure.
  }
}

function envNames(passEnv: string[]): string[] {
  return [...new Set(passEnv)].sort();
}

export function containerRunArgs(
  isolation: IsolationConfig,
  request: IsolationExecutionRequest,
  containerName: string,
  gitMetadataMaskPath?: string,
): string[] {
  const args = [
    "run",
    "--rm",
    "--name",
    containerName,
    "--network",
    isolation.network,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--memory",
    isolation.memory,
    "--pids-limit",
    String(isolation.pidsLimit),
    "--mount",
    `type=bind,${csvMountField("src", request.worktreeDir)},dst=/workspace`,
    ...(gitMetadataMaskPath
      ? [
          "--mount",
          `type=bind,${csvMountField("src", gitMetadataMaskPath)},dst=/workspace/.git,readonly`,
        ]
      : []),
    "--workdir",
    "/workspace",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,noexec,size=256m",
    "--tmpfs",
    "/factory-tmp:rw,nosuid,nodev,noexec,size=256m",
  ];
  if (isolation.readOnlyRootfs) args.push("--read-only");
  for (const name of envNames(request.passEnv ?? [])) args.push("--env", name);
  args.push(isolation.image, "sh", "-lc", request.command);
  return args;
}

function createGitMetadataMask(worktreeDir: string): { filePath: string; cleanup: () => void } {
  const directory = mkdtempSync(path.join(path.dirname(worktreeDir), ".factory-git-mask-"));
  const filePath = path.join(directory, "gitfile");
  writeFileSync(filePath, readWorktreeGitFile(worktreeDir), { mode: 0o600 });
  return {
    filePath,
    cleanup: () => {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function runContainerCommand(
  provider: "docker" | "podman",
  isolation: IsolationConfig,
  request: IsolationExecutionRequest,
): IsolationExecutionResult {
  ensureContainerImage(provider, isolation);
  const name = `factory-verify-${process.pid}-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const timeoutSeconds = request.timeoutSeconds ?? isolation.timeoutSeconds;
  const mask = createGitMetadataMask(request.worktreeDir);
  const args = containerRunArgs(isolation, request, name, mask.filePath);
  const env = buildSetupEnvironment(request.passEnv ?? []);
  const runnerCwd = neutralRunnerCwd();
  let result: ManagedProcessResult;
  try {
    result = runManagedProcess({
      command: provider,
      args,
      cwd: runnerCwd,
      env,
      timeoutMs: timeoutSeconds * 1000,
    });
  } finally {
    cleanupContainer(provider, name);
    mask.cleanup();
  }
  return { provider, command: request.command, result };
}

function substituteCustomRunner(
  isolation: IsolationConfig,
  request: IsolationExecutionRequest,
): { executable: string; args: string[] } {
  const args = isolation.customRunner.args.map((arg) =>
    arg.replaceAll("{worktree}", request.worktreeDir).replaceAll("{command}", request.command),
  );
  return { executable: isolation.customRunner.executable, args };
}

function runCustomCommand(
  isolation: IsolationConfig,
  request: IsolationExecutionRequest,
): IsolationExecutionResult {
  const runner = substituteCustomRunner(isolation, request);
  const timeoutSeconds = request.timeoutSeconds ?? isolation.timeoutSeconds;
  const result = runManagedProcess({
    command: runner.executable,
    args: runner.args,
    cwd: neutralRunnerCwd(),
    env: buildSetupEnvironment(request.passEnv ?? []),
    timeoutMs: timeoutSeconds * 1000,
  });
  return { provider: "custom", command: request.command, result };
}

export function assertIsolationConfigured(config: FactoryConfig): void {
  const isolation = config.isolation;
  if (isolation.provider === "none") {
    throw isolationUnavailable(config, "isolation.provider is none");
  }
  if ((isolation.provider === "docker" || isolation.provider === "podman") && !isolation.image) {
    throw isolationUnavailable(
      config,
      `isolation.provider is ${isolation.provider} but isolation.image is empty`,
    );
  }
  if (isolation.provider === "custom" && !isolation.customRunner.executable) {
    throw isolationUnavailable(
      config,
      "isolation.provider is custom but isolation.customRunner.executable is empty",
    );
  }
}

function executableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function hasExecutablePathSeparator(executable: string): boolean {
  return executable.includes("/") || executable.includes("\\") || /^[A-Za-z]:/.test(executable);
}

export function executableAvailable(executable: string, cwd: string): boolean {
  if (!executable) return false;
  const lookupCwd = hasExecutablePathSeparator(executable) ? cwd : neutralRunnerCwd();
  if (process.platform === "win32") {
    return resolveWindowsExecutable(executable, lookupCwd, process.env) !== undefined;
  }
  if (hasExecutablePathSeparator(executable)) {
    return executableFile(path.resolve(lookupCwd, executable));
  }
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    const directory = entry === "" ? lookupCwd : entry;
    if (executableFile(path.join(directory, executable))) return true;
  }
  return false;
}

export function probeIsolationProvider(
  config: FactoryConfig,
  cwd: string,
): { ok: boolean; detail: string } {
  try {
    assertIsolationConfigured(config);
    const provider = config.isolation.provider;
    if (provider === "docker" || provider === "podman") {
      const version = runCommand(provider, ["--version"], cwd, { allowFailure: true });
      if (!version.ok)
        return { ok: false, detail: `${provider} executable did not run successfully` };
      const image = runCommand(provider, ["image", "inspect", config.isolation.image], cwd, {
        allowFailure: true,
        timeoutMs: 10_000,
      });
      if (image.ok) return { ok: true, detail: `${provider} is available and the image is local` };
      if (config.isolation.pull === "missing") {
        return {
          ok: true,
          detail: `${provider} is available; image is not local but pull-on-missing is enabled`,
        };
      }
      return {
        ok: false,
        detail: `${provider} is available but the configured image is not local and isolation.pull is never`,
      };
    }
    if (provider === "custom") {
      if (!executableAvailable(config.isolation.customRunner.executable, cwd)) {
        return {
          ok: false,
          detail: `custom runner executable '${config.isolation.customRunner.executable}' is not available`,
        };
      }
      return {
        ok: true,
        detail: "custom runner executable is available; isolation strength is operator-defined",
      };
    }
    return { ok: false, detail: "isolation provider is none" };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export function executeIsolatedCommand(
  config: FactoryConfig,
  request: IsolationExecutionRequest,
): IsolationExecutionResult {
  assertIsolationConfigured(config);
  let execution: IsolationExecutionResult;
  if (config.isolation.provider === "docker" || config.isolation.provider === "podman") {
    try {
      execution = runContainerCommand(config.isolation.provider, config.isolation, request);
    } catch (error) {
      if (error instanceof FactoryError && error.code !== "EXTERNAL_TOOL_MISSING") throw error;
      throw providerUnavailable(
        config,
        config.isolation.provider,
        error instanceof Error ? error.message : String(error),
      );
    }
  } else if (config.isolation.provider === "custom") {
    execution = runCustomCommand(config.isolation, request);
  } else {
    throw isolationUnavailable(config, "isolation.provider is none");
  }
  if (execution.result.errorCode === "ENOENT") {
    const executable =
      execution.provider === "custom"
        ? config.isolation.customRunner.executable
        : execution.provider;
    throw providerUnavailable(
      config,
      execution.provider,
      `runner executable '${executable}' was not found`,
    );
  }
  return execution;
}
