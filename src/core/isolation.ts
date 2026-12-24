import { randomUUID } from "node:crypto";
import { accessSync, mkdtempSync, rmSync, statSync, writeFileSync, constants } from "node:fs";
import path from "node:path";
import type {
  CommandConfig,
  FactoryConfig,
  IsolationConfig,
  SetupCommandConfig,
} from "./config.js";
import { FactoryError } from "./errors.js";
import { runCommand } from "./git.js";
import { buildSetupEnvironment } from "./process-env.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";
import { resolveWindowsExecutable } from "./windows-executable.js";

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

export function commandConfigAsShellText(command: CommandConfig | SetupCommandConfig): string {
  if (command.shellCommand !== undefined) return command.shellCommand;
  return [command.executable, ...command.args].map(quotePosixShell).join(" ");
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

/**
 * Container user used when there is no unprivileged host identity to map
 * (Windows hosts, or POSIX processes already running as root). 65534 is the
 * conventional nobody/nogroup identity present in the standard minimal
 * images used for verification.
 */
export const FALLBACK_CONTAINER_USER = "65534:65534";

/**
 * Non-root POSIX host identity for container user mapping. Running the
 * verification process as the invoking host user keeps files written to the
 * bind-mounted worktree owned by the host user instead of root, which avoids
 * permission failures in later host-side git and cleanup operations. Root and
 * Windows executions skip the mapping because there is no unprivileged host
 * identity to preserve (Docker Desktop already remaps ownership).
 */
export function hostContainerUser(): string | undefined {
  if (process.platform === "win32") return undefined;
  if (typeof process.getuid !== "function" || typeof process.getgid !== "function") {
    return undefined;
  }
  const uid = process.getuid();
  const gid = process.getgid();
  if (typeof uid !== "number" || typeof gid !== "number" || uid === 0) {
    return undefined;
  }
  return `${uid}:${gid}`;
}

export function containerRunArgs(
  isolation: IsolationConfig,
  request: IsolationExecutionRequest,
  containerName: string,
  gitMetadataMaskPath?: string,
  hostUser?: string,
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
    // Without an explicit swap limit the kernel allows swap roughly equal to
    // the memory limit on top of it, doubling the effective memory ceiling.
    "--memory-swap",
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
    // mode=1777 is explicit because patched runc versions no longer default
    // tmpfs mounts to world-writable sticky; without it the non-root --user
    // mapping cannot write caches to these filesystems at all.
    "--tmpfs",
    `/tmp:rw,nosuid,nodev,noexec,size=${isolation.tmpfsSize},mode=1777`,
    "--tmpfs",
    `/factory-tmp:rw,nosuid,nodev,noexec,size=${isolation.tmpfsSize},mode=1777`,
  ];
  if (isolation.readOnlyRootfs) args.push("--read-only");
  // Untrusted PR code must never default to UID 0 inside the container. When
  // there is no unprivileged host identity to preserve (Windows, or a POSIX
  // process already running as root), fall back to the conventional nobody
  // user instead of omitting --user entirely.
  const containerUser = hostUser ?? FALLBACK_CONTAINER_USER;
  args.push("--user", containerUser);
  if (hostUser && isolation.provider === "podman") {
    // Rootless podman remaps container users through host subuids by
    // default, so a bare --user would make bind-mounted writes owned by an
    // unmapped subuid the host user cannot clean up — the exact failure the
    // mapping exists to prevent. keep-id maps the invoking host user to the
    // same uid inside the container instead. Docker has no equivalent knob
    // and does not need one: rootful docker writes as the numeric uid
    // directly and Docker Desktop remaps ownership transparently. keep-id is
    // meaningless for the nobody fallback, so it only applies when a real
    // host identity is mapped.
    args.push("--userns", "keep-id");
  }
  // Tooling inside the container generally expects a writable HOME for
  // caches. The operator's explicit passEnv HOME wins when configured.
  if (!envNames(request.passEnv ?? []).includes("HOME")) {
    args.push("--env", "HOME=/factory-tmp");
  }
  for (const name of envNames(request.passEnv ?? [])) args.push("--env", name);
  args.push(isolation.image, "sh", "-lc", request.command);
  return args;
}

function createGitMetadataMask(worktreeDir: string): { filePath: string; cleanup: () => void } {
  const directory = mkdtempSync(path.join(path.dirname(worktreeDir), ".factory-git-mask-"));
  const filePath = path.join(directory, "gitfile");
  // The mask only needs to be a non-empty regular file so the runtime bind
  // mount can shadow the worktree's `.git` gitfile. Copying the real gitfile
  // content would leak host filesystem paths into the container and serve no
  // purpose: the host gitdir path does not resolve inside the container
  // anyway, and git treats the masked directory as "not a repository".
  writeFileSync(filePath, "# masked by sfactory\n", { mode: 0o600 });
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
  const args = containerRunArgs(isolation, request, name, mask.filePath, hostContainerUser());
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
  // Single-pass replacement: sequential replaceAll would substitute a
  // `{command}` placeholder that appears inside the worktree path itself,
  // letting a crafted path inject the command text into unexpected arguments.
  const args = isolation.customRunner.args.map((arg) =>
    arg.replace(/\{worktree\}|\{command\}/g, (match) =>
      match === "{worktree}" ? request.worktreeDir : request.command,
    ),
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
    // Empty PATH entries denote the process current directory. Treating them
    // as lookupCwd would make availability depend on a potentially untrusted
    // worktree, so bare runner lookup intentionally ignores them.
    if (!entry) continue;
    if (executableFile(path.join(entry, executable))) return true;
  }
  return false;
}

export type IsolationProbeState =
  | "none"
  | "invalid-config"
  | "missing-client"
  | "client-error"
  | "daemon-unavailable"
  | "image-local"
  | "image-missing-deferred-pull"
  | "image-missing"
  | "image-uninspectable"
  | "custom-missing"
  | "custom-available";

export interface IsolationProviderProbe {
  ok: boolean;
  detail: string;
  state: IsolationProbeState;
}

function looksLikeMissingLocalImage(stdout: string, stderr: string): boolean {
  const output = `${stdout}\n${stderr}`.toLowerCase();
  return (
    output.includes("no such image") ||
    output.includes("failed to find image") ||
    output.includes("image not found") ||
    output.includes("not found locally") ||
    output.includes("does not exist locally")
  );
}

export function probeIsolationProvider(config: FactoryConfig, cwd: string): IsolationProviderProbe {
  const provider = config.isolation.provider;
  if (provider === "none") {
    return {
      ok: false,
      state: "none",
      detail: "isolation.provider is none; dynamic PR verification fails closed",
    };
  }
  try {
    assertIsolationConfigured(config);
    if (provider === "docker" || provider === "podman") {
      const runnerCwd = neutralRunnerCwd();
      if (!executableAvailable(provider, runnerCwd)) {
        return {
          ok: false,
          state: "missing-client",
          detail: `${provider} executable is not installed or not on PATH`,
        };
      }
      const version = runCommand(provider, ["--version"], runnerCwd, {
        allowFailure: true,
        timeoutMs: 10_000,
      });
      if (!version.ok) {
        return {
          ok: false,
          state: "client-error",
          detail: `${provider} executable is present but did not run successfully`,
        };
      }
      const daemon = runCommand(provider, ["info"], runnerCwd, {
        allowFailure: true,
        timeoutMs: 10_000,
      });
      if (!daemon.ok) {
        return {
          ok: false,
          state: "daemon-unavailable",
          detail: `${provider} client is available, but its daemon or service is inaccessible; dynamic PR isolation cannot run`,
        };
      }
      const image = runCommand(
        provider,
        provider === "podman"
          ? ["image", "exists", config.isolation.image]
          : ["image", "inspect", config.isolation.image],
        runnerCwd,
        {
          allowFailure: true,
          timeoutMs: 10_000,
        },
      );
      if (image.ok) {
        return {
          ok: true,
          state: "image-local",
          detail: `${provider} client and daemon/service are available and the configured image is local`,
        };
      }
      const missingLocalImage =
        provider === "podman"
          ? image.status === 1 && !image.stdout.trim() && !image.stderr.trim()
          : looksLikeMissingLocalImage(image.stdout, image.stderr);
      if (missingLocalImage) {
        if (config.isolation.pull === "missing") {
          return {
            ok: true,
            state: "image-missing-deferred-pull",
            detail: `${provider} client and daemon/service are available; the configured image is not local. isolation.pull is missing, so PR execution may attempt a deferred pull; doctor did not pull it and this is not proof that the pull or execution will succeed`,
          };
        }
        return {
          ok: false,
          state: "image-missing",
          detail: `${provider} client and daemon/service are available, but the configured image is not local and isolation.pull is never`,
        };
      }
      return {
        ok: false,
        state: "image-uninspectable",
        detail: `${provider} client and daemon/service are available, but the configured image could not be inspected; the failure is not recognized as a missing local image. Doctor did not pull the image or start a container`,
      };
    }
    if (provider === "custom") {
      if (!executableAvailable(config.isolation.customRunner.executable, cwd)) {
        return {
          ok: false,
          state: "custom-missing",
          detail: `custom runner executable '${config.isolation.customRunner.executable}' is not available`,
        };
      }
      return {
        ok: true,
        state: "custom-available",
        detail:
          "custom runner executable is available; availability is not proof of isolation strength or policy enforcement",
      };
    }
    return {
      ok: false,
      state: "invalid-config",
      detail: "unsupported isolation provider",
    };
  } catch (error) {
    return {
      ok: false,
      state: "invalid-config",
      detail: error instanceof Error ? error.message : String(error),
    };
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
