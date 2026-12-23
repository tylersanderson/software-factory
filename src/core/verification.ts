import type { CommandConfig, FactoryConfig } from "./config.js";
import { selectPathScopes } from "./path-scopes.js";
import { FactoryError } from "./errors.js";
import { executeIsolatedCommand, commandConfigAsShellText } from "./isolation.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { buildSetupEnvironment } from "./process-env.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";
import { runStructuredHostCommand } from "./structured-command.js";

export interface VerificationExecution {
  command: string;
  cwd: string;
  mode: "isolated" | "host";
  runner?: "docker" | "podman" | "custom";
  status: number | null;
  signal: string | null;
  timedOut: boolean;
  stdoutTail: string;
  stderrTail: string;
  passed: boolean;
}

function resultToExecution(
  command: string,
  cwd: string,
  mode: "isolated" | "host",
  result: ManagedProcessResult,
  runner?: "docker" | "podman" | "custom",
): VerificationExecution {
  if (result.error && !result.timedOut) {
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `verification command could not start in ${cwd}: ${sanitizeProcessOutput(result.error.message)}`,
    );
  }
  return {
    command,
    cwd,
    mode,
    ...(runner ? { runner } : {}),
    status: result.status,
    signal: result.signal,
    timedOut: result.timedOut,
    stdoutTail: sanitizeProcessOutput(result.stdout, 8000),
    stderrTail: sanitizeProcessOutput(result.stderr, 8000),
    passed: result.status === 0 && !result.timedOut && !result.error,
  };
}

export type VerificationCommandInput = string | CommandConfig;

function displayVerificationCommand(command: VerificationCommandInput): string {
  return typeof command === "string" ? command : commandConfigAsShellText(command);
}

export function runVerificationCommand(
  config: FactoryConfig,
  cwd: string,
  command: VerificationCommandInput,
  mode: "isolated" | "host",
): VerificationExecution {
  const display = displayVerificationCommand(command);
  if (!display.trim()) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "verifyCommand is not configured; set it before running canonical verification",
    );
  }
  if (mode === "isolated") {
    const isolated = executeIsolatedCommand(config, {
      command: display,
      worktreeDir: cwd,
      passEnv: config.verify.passEnv,
      timeoutSeconds: config.verify.timeoutSeconds,
    });
    return resultToExecution(display, cwd, mode, isolated.result, isolated.provider);
  }
  const env = buildSetupEnvironment(config.verify.passEnv);
  const timeoutMs = config.verify.timeoutSeconds * 1000;
  const result =
    typeof command === "string" || command.shellCommand !== undefined
      ? runManagedProcess({
          command: display,
          args: [],
          cwd,
          env,
          timeoutMs,
          shell: true,
        })
      : runStructuredHostCommand(command, cwd, env, timeoutMs);
  return resultToExecution(display, cwd, mode, result);
}

export interface ScopedVerificationExecution extends VerificationExecution {
  scope?: string;
  matchedFiles?: string[];
}

export interface PathScopedVerificationResult {
  fallback: boolean;
  changedFiles: string[];
  unmatchedFiles: string[];
  filesIncomplete?: boolean;
  executions: ScopedVerificationExecution[];
  passed: boolean;
}

export function runPathScopedVerification(
  config: FactoryConfig,
  cwd: string,
  files: string[],
  mode: "isolated" | "host",
  options: { filesIncomplete?: boolean } = {},
): PathScopedVerificationResult {
  const selection = selectPathScopes(config.pathScopes, options.filesIncomplete ? [] : files);
  const executions: ScopedVerificationExecution[] = [];
  if (selection.fallback) {
    executions.push(runVerificationCommand(config, cwd, config.verifyCommand, mode));
  } else {
    for (const match of selection.scopes) {
      executions.push({
        ...runVerificationCommand(config, cwd, match.scope.verifyCommand, mode),
        scope: match.prefix,
        matchedFiles: match.matchedFiles,
      });
    }
  }
  return {
    fallback: selection.fallback,
    changedFiles: options.filesIncomplete
      ? [...new Set(files)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      : selection.changedFiles,
    unmatchedFiles: options.filesIncomplete ? [] : selection.unmatchedFiles,
    ...(options.filesIncomplete ? { filesIncomplete: true } : {}),
    executions,
    passed: executions.every((execution) => execution.passed),
  };
}

export function assertVerificationPassed(execution: VerificationExecution, context: string): void {
  if (execution.passed) return;
  const outcome = execution.timedOut
    ? "timed out"
    : execution.status === null
      ? `terminated by signal ${execution.signal ?? "unknown"}`
      : `exited ${execution.status}`;
  throw new FactoryError(
    "VERIFICATION_FAILED",
    `${context} ${outcome}: ${execution.command}\n${execution.stderrTail || execution.stdoutTail}`,
  );
}
