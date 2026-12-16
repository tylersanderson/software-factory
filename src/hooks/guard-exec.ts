#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { evaluateExecCommand } from "../core/guard.js";
import { configPathFor, loadConfig } from "../core/config.js";
import { getCurrentBranch, getPrimaryCheckoutRoot, isLinkedWorktree } from "../core/git.js";
import { isDirectExecution } from "./entrypoint.js";

interface HookPayload {
  tool_input?: {
    command?: string;
    workdir?: string;
  };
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

export async function runGuardExecCli(): Promise<void> {
  const raw = await readStdin();
  let payload: HookPayload;
  try {
    payload = raw.trim() ? (JSON.parse(raw) as HookPayload) : {};
  } catch {
    process.stdout.write(
      `${JSON.stringify({ decision: "block", reason: "software-factory guard unavailable: malformed hook JSON input" })}\n`,
    );
    process.exit(2);
  }

  const workdir = payload.tool_input?.workdir;
  const invocationDir = path.resolve(workdir ?? process.env.DEVIN_PROJECT_DIR ?? process.cwd());
  let config;
  try {
    const primaryRoot = getPrimaryCheckoutRoot(invocationDir);
    try {
      config = loadConfig(primaryRoot);
    } catch (error) {
      if (existsSync(configPathFor(primaryRoot))) {
        process.stdout.write(
          `${JSON.stringify({
            decision: "block",
            reason: `software-factory guard unavailable: ${error instanceof Error ? error.message : String(error)}. Repair .factory/config.json or run software-factory doctor before executing shell commands.`,
          })}\n`,
        );
        process.exit(2);
      }
      config = undefined;
    }
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({
        decision: "block",
        reason: `software-factory guard unavailable: unable to resolve the trusted primary checkout: ${error instanceof Error ? error.message : String(error)}`,
      })}\n`,
    );
    process.exit(2);
  }

  if (typeof payload.tool_input?.command !== "string" || !payload.tool_input.command) {
    process.stdout.write(
      `${JSON.stringify({ decision: "block", reason: "software-factory guard unavailable: hook payload did not contain a shell command" })}\n`,
    );
    process.exit(2);
  }

  try {
    const result = evaluateExecCommand(payload.tool_input.command, {
      workdir: invocationDir,
      ...(config ? { config } : {}),
      resolveBranch: (dir) => getCurrentBranch(dir),
      resolveIsLinkedWorktree: (dir) => isLinkedWorktree(dir),
    });
    if (!result.allowed) {
      process.stdout.write(JSON.stringify({ decision: "block", reason: result.reason }) + "\n");
      process.exit(2);
    }
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({
        decision: "block",
        reason: `software-factory guard unavailable: ${error instanceof Error ? error.message : String(error)}`,
      })}\n`,
    );
    process.exit(2);
  }
  process.exit(0);
}

if (isDirectExecution(import.meta.url)) {
  void runGuardExecCli();
}
