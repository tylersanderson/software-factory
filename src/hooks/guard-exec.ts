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

function writeBlock(reason: string): Promise<void> {
  return writeFully(process.stdout, `${JSON.stringify({ decision: "block", reason })}\n`);
}

export async function runGuardExecCli(): Promise<number> {
  const raw = await readStdin();
  let payload: HookPayload;
  try {
    payload = raw.trim() ? (JSON.parse(raw) as HookPayload) : {};
  } catch {
    await writeBlock("software-factory guard unavailable: malformed hook JSON input");
    return 2;
  }

  const workdir = payload.tool_input?.workdir;
  const invocationDir = path.resolve(
    normalizeHostPathInput(workdir ?? process.env.DEVIN_PROJECT_DIR ?? process.cwd()),
  );
  let config;
  let primaryRoot: string;
  try {
    primaryRoot = getPrimaryCheckoutRoot(invocationDir);
    try {
      config = loadConfig(primaryRoot);
    } catch (error) {
      if (existsSync(configPathFor(primaryRoot))) {
        await writeBlock(
          `software-factory guard unavailable: ${error instanceof Error ? error.message : String(error)}. Repair .factory/config.json or run software-factory doctor before executing shell commands.`,
        );
        return 2;
      }
      config = undefined;
    }
  } catch (error) {
    await writeBlock(
      `software-factory guard unavailable: unable to resolve the trusted primary checkout: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }

  if (typeof payload.tool_input?.command !== "string" || !payload.tool_input.command) {
    await writeBlock(
      "software-factory guard unavailable: hook payload did not contain a shell command",
    );
    return 2;
  }

  try {
    const result = evaluateExecCommand(payload.tool_input.command, {
      workdir: invocationDir,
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
      await writeBlock(result.reason ?? "software-factory guard denied this command");
      return 2;
    }
  } catch (error) {
    await writeBlock(
      `software-factory guard unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
  return 0;
}

if (isDirectExecution(import.meta.url)) {
  void runGuardExecCli().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
