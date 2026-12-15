import { existsSync } from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, type FactoryConfig } from "./config.js";

export interface SessionContextInput {
  branch?: string;
  isLinkedWorktree?: boolean;
  projectDir?: string;
  hooksPath?: string;
  missingFiles?: string[];
  config?: FactoryConfig;
}

export function buildSessionContext(input: SessionContextInput): string {
  const config = input.config ?? DEFAULT_CONFIG;
  const notes: string[] = [];
  const projectName = input.projectDir ? path.basename(input.projectDir) : "";

  if (input.branch !== undefined) {
    if (input.isLinkedWorktree === true) {
      notes.push(
        projectName ? `Checkout: linked worktree (${projectName}).` : "Checkout: linked worktree.",
      );
    } else if (input.isLinkedWorktree === false) {
      notes.push(
        `Checkout: primary worktree (keep on '${config.baseBranch}'; use \`software-factory worktree create <issue>\` for factory-run or \`software-factory worktree create-pr <pr>\` for factory-triage).`,
      );
    }

    if (input.branch === config.baseBranch) {
      notes.push(
        `Currently on branch '${config.baseBranch}' — create a feature branch before making commits (direct commits/pushes to ${config.baseBranch} are blocked).`,
      );
    } else if (input.isLinkedWorktree === false) {
      notes.push(
        `Warning: primary checkout is on non-${config.baseBranch} branch '${input.branch}' — parallel sessions share this directory.`,
      );
    } else if (input.branch) {
      notes.push(`Active branch: ${input.branch}.`);
    }
  }

  for (const file of input.missingFiles ?? []) {
    const copyRule = config.worktree.copyFiles.find((entry) => entry.to === file);
    notes.push(
      copyRule
        ? `Missing ${file} — copy the template with \`cp ${copyRule.from} ${file}\` only if it is non-secret, then use non-secret local development values; never place real tokens or credentials in factory worktrees.`
        : `Missing required file ${file}.`,
    );
  }

  if (input.hooksPath !== undefined && input.hooksPath !== ".githooks") {
    notes.push(
      "Local git pre-push hook is not installed — install it explicitly if this project uses factory git hooks.",
    );
  }

  return notes.join(" ");
}

export function missingConfiguredFiles(projectDir: string, config: FactoryConfig): string[] {
  const missing = new Set<string>();
  for (const entry of config.worktree.copyFiles) {
    if (!existsSync(path.join(projectDir, entry.to))) missing.add(entry.to);
  }
  return [...missing];
}
