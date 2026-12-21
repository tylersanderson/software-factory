import type { FactoryConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import { executeIsolatedCommand } from "./isolation.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { buildSetupEnvironment } from "./process-env.js";
import { runManagedProcess, type ManagedProcessResult } from "./setup-process.js";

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

export function runVerificationCommand(
  config: FactoryConfig,
  cwd: string,
  command: string,
  mode: "isolated" | "host",
): VerificationExecution {
  if (!command.trim()) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "verifyCommand is not configured; set it before running canonical verification",
    );
  }
  if (mode === "isolated") {
    const isolated = executeIsolatedCommand(config, {
      command,
      worktreeDir: cwd,
      passEnv: config.verify.passEnv,
      timeoutSeconds: config.verify.timeoutSeconds,
    });
    return resultToExecution(command, cwd, mode, isolated.result, isolated.provider);
  }
  const result = runManagedProcess({
    command,
    args: [],
    cwd,
    env: buildSetupEnvironment(config.verify.passEnv),
    timeoutMs: config.verify.timeoutSeconds * 1000,
    shell: true,
  });
  return resultToExecution(command, cwd, mode, result);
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
