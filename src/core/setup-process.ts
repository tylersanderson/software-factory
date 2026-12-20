import { spawnSync } from "node:child_process";
import path from "node:path";
import { packageRoot } from "./package-meta.js";

export interface ManagedProcessRequest {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  shell?: boolean;
  windowsVerbatimArguments?: boolean;
}

export interface ManagedProcessResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
  errorCode?: string;
  timedOut: boolean;
}

export interface ManagedProcessRunnerPayload {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorMessage?: string;
  errorCode?: string;
}

export function runManagedProcess(request: ManagedProcessRequest): ManagedProcessResult {
  const helperTimeout = request.timeoutMs + 10_000;
  const runnerPath = path.join(packageRoot(), "dist", "core", "setup-process-runner.js");
  const spawned = spawnSync(process.execPath, [runnerPath], {
    encoding: "utf8",
    input: JSON.stringify(request),
    stdio: ["pipe", "pipe", "pipe"],
    timeout: helperTimeout,
    maxBuffer: 1024 * 1024,
  });
  if (spawned.error) {
    const code = (spawned.error as NodeJS.ErrnoException).code;
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: spawned.stderr || "",
      error:
        code === "ETIMEDOUT"
          ? new Error(`setup process supervisor timed out after ${helperTimeout}ms`)
          : spawned.error,
      ...(code ? { errorCode: code } : {}),
      timedOut: code === "ETIMEDOUT",
    };
  }
  if (spawned.status !== 0) {
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: spawned.stderr || "",
      error: new Error(
        `setup process supervisor exited ${spawned.status ?? spawned.signal ?? "without a status"}: ${spawned.stderr || spawned.stdout}`,
      ),
      timedOut: false,
    };
  }
  let payload: ManagedProcessRunnerPayload;
  try {
    payload = JSON.parse(spawned.stdout) as ManagedProcessRunnerPayload;
  } catch (error) {
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: spawned.stderr || "",
      error: new Error(
        `setup process supervisor returned unreadable output: ${error instanceof Error ? error.message : String(error)}`,
      ),
      timedOut: false,
    };
  }
  return {
    status: payload.status,
    signal: payload.signal,
    stdout: payload.stdout ?? "",
    stderr: payload.stderr ?? "",
    ...(payload.errorMessage ? { error: new Error(payload.errorMessage) } : {}),
    ...(payload.errorCode ? { errorCode: payload.errorCode } : {}),
    timedOut: payload.timedOut,
  };
}
