import { spawnSync } from "node:child_process";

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

const RUNNER_SCRIPT = [
  'import { spawn } from "node:child_process";',
  'import { readFileSync } from "node:fs";',
  "const request = JSON.parse(readFileSync(0, 'utf8'));",
  "const spawnResult = (() => {",
  "  try {",
  "    return {",
  "      child: spawn(request.command, request.args, {",
  "        cwd: request.cwd,",
  "        env: request.env,",
  "        shell: request.shell === true,",
  "        detached: process.platform !== 'win32',",
  "        windowsVerbatimArguments: request.windowsVerbatimArguments === true,",
  "        stdio: ['ignore', 'pipe', 'pipe'],",
  "      }),",
  "    };",
  "  } catch (error) {",
  "    return { error };",
  "  }",
  "})();",
  "if ('error' in spawnResult) {",
  "  const error = spawnResult.error;",
  "  process.stdout.write(JSON.stringify({",
  "    status: null,",
  "    signal: null,",
  "    stdout: '',",
  "    stderr: '',",
  "    timedOut: false,",
  "    errorMessage: error instanceof Error ? error.message : String(error),",
  "    errorCode: error && typeof error === 'object' && 'code' in error ? error.code : undefined,",
  "  }));",
  "} else {",
  "const child = spawnResult.child;",
  "let stdout = '';",
  "let stderr = '';",
  "let timedOut = false;",
  "let finished = false;",
  "let forceTimer;",
  "const append = (current, chunk) => {",
  "  const next = current + chunk;",
  "  return next.length > 65536 ? next.slice(-65536) : next;",
  "};",
  "const killTree = (signal) => {",
  "  if (child.pid === undefined) return;",
  "  if (process.platform === 'win32') {",
  "    try {",
  "      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });",
  "    } catch {}",
  "    try { child.kill(); } catch {}",
  "    return;",
  "  }",
  "  try { process.kill(-child.pid, signal); } catch {",
  "    try { child.kill(signal); } catch {}",
  "  }",
  "};",
  "const timeout = setTimeout(() => {",
  "  timedOut = true;",
  "  killTree('SIGTERM');",
  "  forceTimer = setTimeout(() => killTree('SIGKILL'), 500);",
  "  forceTimer.unref();",
  "}, request.timeoutMs);",
  "const finish = (result) => {",
  "  if (finished) return;",
  "  finished = true;",
  "  clearTimeout(timeout);",
  "  if (forceTimer) clearTimeout(forceTimer);",
  "  process.stdout.write(JSON.stringify({ ...result, stdout, stderr, timedOut }));",
  "};",
  "child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });",
  "child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });",
  "child.on('error', (error) => finish({ status: null, signal: null, errorMessage: error.message, errorCode: error.code }));",
  "child.on('close', (status, signal) => finish({ status, signal }));",
  "}",
].join("\n");

interface RunnerPayload {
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
  const spawned = spawnSync(process.execPath, ["-e", RUNNER_SCRIPT], {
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
  let payload: RunnerPayload;
  try {
    payload = JSON.parse(spawned.stdout) as RunnerPayload;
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
