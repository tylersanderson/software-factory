import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { ManagedProcessRequest, ManagedProcessRunnerPayload } from "./setup-process.js";

type SpawnAttempt = { child: ChildProcess } | { error: unknown };
type RunnerCompletion = Pick<ManagedProcessRunnerPayload, "status" | "signal"> &
  Partial<Pick<ManagedProcessRunnerPayload, "errorMessage" | "errorCode">>;

const OUTPUT_LIMIT = 65_536;
const request = JSON.parse(readFileSync(0, "utf8")) as ManagedProcessRequest;

function writePayload(payload: ManagedProcessRunnerPayload): void {
  process.stdout.write(JSON.stringify(payload));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function spawnManagedChild(): SpawnAttempt {
  try {
    return {
      child: spawn(request.command, request.args, {
        cwd: request.cwd,
        env: request.env,
        shell: request.shell === true,
        detached: process.platform !== "win32",
        windowsVerbatimArguments: request.windowsVerbatimArguments === true,
        stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (error) {
    return { error };
  }
}

interface OutputCapture {
  text: string;
  decoder: StringDecoder;
}

function createOutputCapture(): OutputCapture {
  return { text: "", decoder: new StringDecoder("utf8") };
}

function appendText(current: string, addition: string): string {
  const next = current + addition;
  return next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next;
}

function appendOutput(capture: OutputCapture, chunk: Buffer | string): void {
  capture.text = appendText(capture.text, capture.decoder.write(chunk));
}

function completeOutput(capture: OutputCapture): string {
  return appendText(capture.text, capture.decoder.end());
}

const spawnResult = spawnManagedChild();
if ("error" in spawnResult) {
  writePayload({
    status: null,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    errorMessage: errorMessage(spawnResult.error),
    errorCode: errorCode(spawnResult.error),
  });
} else {
  const child = spawnResult.child;
  const stdout = createOutputCapture();
  const stderr = createOutputCapture();
  let timedOut = false;
  let finished = false;
  let completion: RunnerCompletion | undefined;
  let forceTimer: NodeJS.Timeout | undefined;

  const killTree = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) return;
    if (process.platform === "win32") {
      try {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // Taskkill is best effort; direct child termination follows.
      }
      try {
        child.kill();
      } catch {
        // The child may already have exited.
      }
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // The child may already have exited.
      }
    }
  };

  const writeCompletion = (result: RunnerCompletion): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    if (forceTimer) clearTimeout(forceTimer);
    writePayload({
      ...result,
      stdout: completeOutput(stdout),
      stderr: completeOutput(stderr),
      timedOut,
    });
  };

  const timeout = setTimeout(() => {
    timedOut = true;
    killTree("SIGTERM");
    if (process.platform !== "win32") {
      forceTimer = setTimeout(() => {
        forceTimer = undefined;
        killTree("SIGKILL");
        if (completion) writeCompletion(completion);
      }, 500);
    }
  }, request.timeoutMs);

  const finish = (result: RunnerCompletion): void => {
    if (finished) return;
    if (forceTimer) {
      completion ??= result;
      return;
    }
    writeCompletion(result);
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    appendOutput(stdout, chunk);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    appendOutput(stderr, chunk);
  });
  child.on("error", (error) => {
    finish({
      status: null,
      signal: null,
      errorMessage: errorMessage(error),
      errorCode: errorCode(error),
    });
  });
  child.on("close", (status, signal) => {
    finish({ status, signal });
  });
}
