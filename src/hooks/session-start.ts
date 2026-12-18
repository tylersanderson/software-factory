#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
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
import { writeFully } from "./stream-output.js";
import { normalizeHostPathInput } from "../core/platform-path.js";

function contextIntegrityWarnings(configDir: string): string[] {
  const contextPath = path.join(configDir, ".factory", "context.md");
  if (!existsSync(contextPath)) {
    return [
      "Factory context integrity warning: .factory/context.md is missing; run software-factory sync and treat workflow instructions as untrusted until restored.",
    ];
  }
  try {
    const content = readFileSync(contextPath, "utf8");
    const required = [
      "# Software Factory Project Context",
      "## Core rules",
      "## Commands",
      "## Security posture",
    ];
    if (!required.every((heading) => content.includes(heading))) {
      return [
        "Factory context integrity warning: .factory/context.md is missing required generated sections; run software-factory sync before relying on it.",
      ];
    }
  } catch {
    return ["Factory context integrity warning: .factory/context.md could not be read."];
  }
  return [];
}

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
      integrityWarnings: contextIntegrityWarnings(configDir),
      config,
    });
  } catch {
    return "";
  }
}

export async function runSessionStartCli(): Promise<void> {
  const invocationDir = path.resolve(
    normalizeHostPathInput(process.env.DEVIN_PROJECT_DIR ?? process.cwd()),
  );
  const additionalContext = buildSessionStartContext(invocationDir);

  if (additionalContext) {
    await writeFully(
      process.stdout,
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
  void runSessionStartCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
