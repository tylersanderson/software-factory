#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { getCurrentBranch, getRepositoryRoot, isLinkedWorktree, runGit } from "../core/git.js";
import { buildSessionContext, missingConfiguredFiles } from "../core/session-context.js";

export function runSessionStartCli(): void {
  const invocationDir = process.env.DEVIN_PROJECT_DIR ?? process.cwd();
  const projectDir = getRepositoryRoot(invocationDir) ?? invocationDir;
  let additionalContext: string;
  try {
    const config = loadConfig(projectDir);
    const hooksPath = runGit(projectDir, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    additionalContext = buildSessionContext({
      branch: getCurrentBranch(projectDir),
      isLinkedWorktree: isLinkedWorktree(projectDir),
      projectDir,
      hooksPath: existsSync(path.join(projectDir, ".githooks", "pre-push"))
        ? hooksPath
        : ".githooks",
      missingFiles: missingConfiguredFiles(projectDir, config),
      config,
    });
  } catch {
    additionalContext = "";
  }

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
  runSessionStartCli();
}
