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
import { buildSessionStartContext } from "./session-start.js";

export type HookHost = "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini";
interface HookPayload {
  cwd?: unknown;
  command?: unknown;
  tool_input?: {
    command?: unknown;
    workdir?: unknown;
    cwd?: unknown;
  };
  tool_info?: {
    command_line?: unknown;
    cwd?: unknown;
  };
  workspace_roots?: unknown;
}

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

function projectEnvVar(host: HookHost): string | undefined {
  if (host === "devin") return "DEVIN_PROJECT_DIR";
  if (host === "claude") return "CLAUDE_PROJECT_DIR";
  if (host === "cursor") return "CURSOR_PROJECT_DIR";
  if (host === "gemini") return "GEMINI_PROJECT_DIR";
  return undefined;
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
  const envVar = projectEnvVar(host);
  const envValue = envVar ? process.env[envVar] : undefined;
  return path.resolve(normalizeHostPathInput(payloadCwd(payload) ?? envValue ?? process.cwd()));
}

function normalizeCommand(host: HookHost, payload: HookPayload): string | undefined {
  if (host === "cursor") return typeof payload.command === "string" ? payload.command : undefined;
  if (host === "windsurf") {
    return typeof payload.tool_info?.command_line === "string"
      ? payload.tool_info.command_line
      : undefined;
  }
  return typeof payload.tool_input?.command === "string" ? payload.tool_input.command : undefined;
}

async function emitGuardDeny(host: HookHost, reason: string): Promise<number> {
  if (host === "claude" || host === "codex") {
    await writeJson({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    });
    return 0;
  }
  if (host === "cursor") {
    await writeJson({ permission: "deny", user_message: reason, agent_message: reason });
    return 0;
  }
  if (host === "windsurf") {
    await writeFully(process.stderr, `${reason}\n`);
    return 2;
  }
  if (host === "gemini") {
    await writeJson({ decision: "deny", reason });
    return 0;
  }
  await writeJson({ decision: "block", reason });
  return 2;
}

function emitGuardUnavailable(host: HookHost, reason: string): Promise<number> {
  // A missing/malformed payload or an internal evaluation error means the guard
  // cannot establish that the command is safe. Fail closed rather than letting
  // an adapter or runtime incompatibility silently remove the mechanical guard.
  return emitGuardDeny(host, `software-factory guard unavailable: ${reason}`);
}

async function emitSessionContext(host: HookHost, additionalContext: string): Promise<void> {
  if (!additionalContext) return;
  if (host === "gemini") {
    await writeJson({
      additionalContext,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
    });
    return;
  }
  await writeJson({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext,
    },
  });
}

async function runGuard(host: HookHost, payload: HookPayload): Promise<number> {
  const command = normalizeCommand(host, payload);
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
          `${error instanceof Error ? error.message : String(error)}. Repair .factory/config.json or run software-factory doctor before executing shell commands.`,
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
      return await emitGuardDeny(
        host,
        result.reason ?? "software-factory guard denied this command",
      );
    }
  } catch (error) {
    return emitGuardUnavailable(host, error instanceof Error ? error.message : String(error));
  }
  return 0;
}

function isHookHost(value: unknown): value is HookHost {
  return (
    typeof value === "string" &&
    ["devin", "claude", "codex", "cursor", "windsurf", "gemini"].includes(value)
  );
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
  let payload: HookPayload;
  try {
    payload = raw.trim() ? (JSON.parse(raw) as HookPayload) : {};
  } catch {
    if (kind === "guard") return emitGuardUnavailable(host, "malformed hook JSON input");
    return 0;
  }

  if (kind === "guard") {
    return runGuard(host, payload);
  }
  const context = buildSessionStartContext(invocationDirectory(host, payload));
  await emitSessionContext(host, context);
  return 0;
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
