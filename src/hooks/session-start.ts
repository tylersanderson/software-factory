#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import {
  getCurrentBranch,
  getPrimaryCheckoutRoot,
  getRepositoryRoot,
  isLinkedWorktree,
  runGit,
} from "../core/git.js";
import { buildSessionContext, missingConfiguredFiles } from "../core/session-context.js";
import { isDirectExecution } from "./entrypoint.js";

export function buildSessionStartContext(invocationDir: string): string {
  const projectDir = getRepositoryRoot(invocationDir) ?? invocationDir;
  try {
    const configDir = getPrimaryCheckoutRoot(invocationDir);
    const config = loadConfig(configDir);
    const hooksPath = runGit(configDir, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    return buildSessionContext({
      branch: getCurrentBranch(projectDir),
      isLinkedWorktree: isLinkedWorktree(projectDir),
      projectDir,
      hooksPath: existsSync(path.join(configDir, ".githooks", "pre-push"))
        ? hooksPath
        : ".githooks",
      missingFiles: missingConfiguredFiles(projectDir, config),
      config,
    });
  } catch {
    return "";
  }
}

export function runSessionStartCli(): void {
  const invocationDir = process.env.DEVIN_PROJECT_DIR ?? process.cwd();
  const additionalContext = buildSessionStartContext(invocationDir);

  if (additionalContext) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext,
        },
      }) + "\n",
    );
  }
}

if (isDirectExecution(import.meta.url)) {
  runSessionStartCli();
}
