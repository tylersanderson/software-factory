#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { evaluateExecCommand } from "../core/guard.js";
import { configPathFor, loadConfig } from "../core/config.js";
import { getCurrentBranch, getPrimaryCheckoutRoot, isLinkedWorktree } from "../core/git.js";
import { isDirectExecution } from "./entrypoint.js";
import { writeFully } from "./stream-output.js";
import { normalizeHostPathInput } from "../core/platform-path.js";
import { isFactoryPrWorktreePath } from "../core/worktree-paths.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { buildSessionStartContext } from "./session-start.js";
import {
  HOST_HOOK_CODECS,
  isHookHost,
  type HookHost,
  type HookPayload,
} from "../agents/hook-codecs.js";

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      raw += chunk;
    });
    process.stdin.on("end", () => {
      resolve(raw);
    });
  });
}

function writeJson(value: unknown): Promise<void> {
  return writeFully(process.stdout, `${JSON.stringify(value)}\n`);
}

function payloadCwd(payload: HookPayload): string | undefined {
  if (typeof payload.cwd === "string" && payload.cwd) return payload.cwd;
  if (typeof payload.tool_input?.cwd === "string" && payload.tool_input.cwd) {
    return payload.tool_input.cwd;
  }
  if (typeof payload.tool_input?.workdir === "string" && payload.tool_input.workdir) {
    return payload.tool_input.workdir;
  }
  if (typeof payload.tool_info?.cwd === "string" && payload.tool_info.cwd) {
    return payload.tool_info.cwd;
  }
  if (Array.isArray(payload.workspace_roots) && typeof payload.workspace_roots[0] === "string") {
    return payload.workspace_roots[0];
  }
  return undefined;
}

function invocationDirectory(host: HookHost, payload: HookPayload): string {
  const envVar = HOST_HOOK_CODECS[host].projectEnvVar;
  const envValue = envVar ? process.env[envVar] : undefined;
  return path.resolve(normalizeHostPathInput(payloadCwd(payload) ?? envValue ?? process.cwd()));
}

async function emitGuardDeny(host: HookHost, reason: string): Promise<number> {
  const encoded = HOST_HOOK_CODECS[host].encodeGuardDeny(reason);
  if (encoded.json !== undefined) await writeJson(encoded.json);
  if (encoded.stderrText !== undefined) await writeFully(process.stderr, `${encoded.stderrText}\n`);
  return encoded.exitCode;
}

function emitGuardUnavailable(host: HookHost, reason: string): Promise<number> {
  // A missing/malformed payload or an internal evaluation error means the guard
  // cannot establish that the command is safe. Fail closed rather than letting
  // an adapter or runtime incompatibility silently remove the mechanical guard.
  return emitGuardDeny(host, `sfactory guard unavailable: ${reason}`);
}

export async function runHostGuard(host: HookHost, payload: HookPayload): Promise<number> {
  const codec = HOST_HOOK_CODECS[host];
  const command = codec.extractCommand(payload);
  if (!command) {
    return emitGuardUnavailable(host, `${host} hook payload did not contain a shell command`);
  }
  const workdir = invocationDirectory(host, payload);
  let config;
  let primaryRoot: string;
  try {
    primaryRoot = getPrimaryCheckoutRoot(workdir);
    try {
      config = loadConfig(primaryRoot);
    } catch (error) {
      if (existsSync(configPathFor(primaryRoot))) {
        return await emitGuardUnavailable(
          host,
          `${error instanceof Error ? error.message : String(error)}. Repair .factory/config.json or run ${inferCliPrefix(primaryRoot)} doctor before executing shell commands.`,
        );
      }
      config = undefined;
    }
  } catch (error) {
    return emitGuardUnavailable(
      host,
      `unable to resolve the trusted primary checkout: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    const result = evaluateExecCommand(command, {
      workdir,
      ...(config ? { config } : {}),
      resolveBranch: (dir) => getCurrentBranch(dir),
      resolveIsLinkedWorktree: (dir) => isLinkedWorktree(dir),
      ...(config
        ? {
            resolveIsFactoryPrWorktree: (dir: string) =>
              isFactoryPrWorktreePath(dir, primaryRoot, config),
          }
        : {}),
    });
    if (!result.allowed) {
      return await emitGuardDeny(host, result.reason ?? "sfactory guard denied this command");
    }
  } catch (error) {
    return emitGuardUnavailable(host, error instanceof Error ? error.message : String(error));
  }
  return 0;
}

export async function runHostSessionStart(host: HookHost, payload: HookPayload): Promise<number> {
  const context = buildSessionStartContext(invocationDirectory(host, payload));
  if (!context) return 0;
  const encoded = HOST_HOOK_CODECS[host].encodeSessionContext(context);
  if (encoded !== undefined) await writeJson(encoded);
  return 0;
}

export function parseHookPayload(raw: string): { ok: true; payload: HookPayload } | { ok: false } {
  try {
    return { ok: true, payload: raw.trim() ? (JSON.parse(raw) as HookPayload) : {} };
  } catch {
    return { ok: false };
  }
}

export async function readHookStdin(): Promise<string> {
  return readStdin();
}

export async function runHostHookCli(argv: string[]): Promise<number> {
  const [hostArg, kindArg] = argv;
  if (!isHookHost(hostArg) || (kindArg !== "guard" && kindArg !== "session-start")) {
    await writeFully(process.stderr, "usage: host-hook <host> <guard|session-start>\n");
    return 64;
  }
  const host = hostArg;
  const kind = kindArg;
  const raw = await readStdin();
  const parsed = parseHookPayload(raw);
  if (!parsed.ok) {
    if (kind === "guard") return emitGuardUnavailable(host, "malformed hook JSON input");
    return 0;
  }

  if (kind === "guard") {
    return runHostGuard(host, parsed.payload);
  }
  return runHostSessionStart(host, parsed.payload);
}

if (isDirectExecution(import.meta.url)) {
  void runHostHookCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
