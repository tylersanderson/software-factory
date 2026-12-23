import path from "node:path";
import type { CommandConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";
import { resolveWindowsExecutable } from "./windows-executable.js";

export type StructuredCommand = Extract<CommandConfig, { executable: string }>;

function launchFailure(message: string): ManagedProcessResult {
  return {
    status: null,
    signal: null,
    stdout: "",
    stderr: "",
    error: new Error(message),
    timedOut: false,
  };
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
  assertNoWindowsLineBreaks(value, "structured executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `structured executable is unsafe to invoke through cmd.exe: ${value}`,
    );
  }
  return `"${escapeWindowsPercent(value)}"`;
}

export function quoteWindowsBatchArgument(value: string): string {
  assertNoWindowsLineBreaks(value, "structured argument");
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
  command: StructuredCommand,
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): ManagedProcessResult {
  const normalizedExecutable = path.normalize(executable);
  const commandLine = [
    quoteWindowsBatchCommand(normalizedExecutable),
    ...command.args.map(quoteWindowsBatchArgument),
  ].join(" ");
  const comspec =
    Object.entries(env).find(([key]) => key.toLowerCase() === "comspec")?.[1] ?? "cmd.exe";
  return runManagedProcess({
    command: comspec,
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${commandLine}"`],
    cwd,
    env,
    timeoutMs,
    windowsVerbatimArguments: true,
  });
}

/**
 * Launch a trusted structured command without host shell interpretation. On
 * Windows, bare names are resolved through PATH/PATHEXT before CreateProcess
 * can search the controlled working directory, and batch files are invoked
 * through cmd.exe with metacharacter-safe argument quoting.
 */
export function runStructuredHostCommand(
  command: StructuredCommand,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): ManagedProcessResult {
  if (process.platform !== "win32") {
    return runManagedProcess({
      command: command.executable,
      args: command.args,
      cwd,
      env,
      timeoutMs,
    });
  }
  const resolution = resolveWindowsExecutable(command.executable, cwd, env);
  if (!resolution) {
    return launchFailure(
      `No executable matching ${command.executable} was found using PATHEXT. Bare command names are resolved only from PATH; use an explicit relative path for repository-local scripts.`,
    );
  }
  if (resolution.kind === "unsupported") {
    return launchFailure(
      `${resolution.extension} scripts are not launched implicitly on Windows; invoke the intended interpreter explicitly or use intentional shellCommand configuration.`,
    );
  }
  if (resolution.kind === "batch") {
    return spawnWindowsBatchCommand(command, resolution.executable, cwd, env, timeoutMs);
  }
  return runManagedProcess({
    command: resolution.executable,
    args: command.args,
    cwd,
    env,
    timeoutMs,
  });
}
