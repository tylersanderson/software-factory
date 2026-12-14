#!/usr/bin/env node
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExecCommand } from "../core/guard.js";
import { loadConfig } from "../core/config.js";
import { getCurrentBranch, getRepositoryRoot, isLinkedWorktree } from "../core/git.js";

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
    process.exit(0);
  }

  const workdir = payload.tool_input?.workdir;
  const invocationDir = workdir ?? process.env.DEVIN_PROJECT_DIR ?? process.cwd();
  const projectDir = getRepositoryRoot(invocationDir) ?? invocationDir;
  let config;
  try {
    config = loadConfig(projectDir);
  } catch {
    config = undefined;
  }

  try {
    const result = evaluateExecCommand(payload.tool_input?.command ?? "", {
      ...(workdir ? { workdir } : {}),
      ...(config ? { config } : {}),
      resolveBranch: (dir) => getCurrentBranch(dir ?? workdir ?? projectDir),
      resolveIsLinkedWorktree: (dir) => isLinkedWorktree(dir ?? workdir ?? projectDir),
    });
    if (!result.allowed) {
      process.stdout.write(JSON.stringify({ decision: "block", reason: result.reason }) + "\n");
      process.exit(2);
    }
  } catch {
    // Hooks are guardrails, not a reason to break unrelated shell usage in malformed directories.
  }
  process.exit(0);
}

function isDirectExecution(): boolean {
  try {
    return Boolean(
      process.argv[1] &&
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(process.argv[1])),
    );
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  void runGuardExecCli();
}
