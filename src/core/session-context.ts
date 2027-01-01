import { existsSync } from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, type FactoryConfig } from "./config.js";
import { improvementProposalsPolicyPath } from "./options.js";
import { baseContextRules } from "./project-context.js";

export interface SessionContextInput {
  branch?: string;
  isLinkedWorktree?: boolean;
  projectDir?: string;
  hooksPath?: string;
  missingFiles?: string[];
  integrityWarnings?: string[];
  config?: FactoryConfig;
  /**
   * Linked-mode CLI invocation prefix. When present, worktree guidance points
   * at the dynamic `<cliPrefix> context` command instead of the vendored
   * `.factory/context.md` file.
   */
  cliPrefix?: string;
  /** Extra dynamic operating-contract notes injected in linked mode. */
  operatingNotes?: string[];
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
      const contractSource = input.cliPrefix
        ? `the output of \`${input.cliPrefix} context\``
        : ".factory/context.md";
      notes.push(
        `Checkout: primary worktree (keep on '${config.baseBranch}'; use the issue/PR worktree commands shown in ${contractSource} for factory-run or factory-triage).`,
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

  notes.push(...baseContextRules(config));

  for (const file of input.missingFiles ?? []) {
    const copyRule = config.worktree.copyFiles.find((entry) => entry.to === file);
    notes.push(
      copyRule
        ? `Missing ${file} — copy the template from \`${copyRule.from}\` to \`${file}\` only if it is non-secret, then use non-secret local development values; never place real tokens or credentials in factory worktrees.`
        : `Missing required file ${file}.`,
    );
  }

  if (input.hooksPath !== undefined && input.hooksPath !== ".githooks") {
    notes.push(
      "Local git pre-push hook is not installed — install it explicitly if this project uses factory git hooks.",
    );
  }

  if (config.security.prExecutionMode === "host") {
    notes.push(
      "Security warning: host execution is enabled for dynamic PR commands; use isolated mode unless the operator intentionally accepts host credential exposure.",
    );
  }
  if (config.security.readyApprovers.length === 0) {
    notes.push(
      "Security note: readiness approval-author provenance is optional because security.readyApprovers is empty.",
    );
  }
  if (config.isolation.network === "bridge" && config.security.prExecutionMode === "isolated") {
    notes.push("Security warning: isolated PR execution has bridge networking enabled.");
  }
  if (config.security.prExecutionMode === "isolated" && config.isolation.provider === "none") {
    notes.push(
      "Security note: isolated PR execution is enabled but no isolation provider is configured, so dynamic PR verification fails closed.",
    );
  }
  if (config.security.lifecycleMode !== "strict") {
    notes.push("Security warning: issue lifecycle enforcement is advisory rather than strict.");
  }
  if (!config.security.strictCommandPolicy) {
    notes.push("Security warning: strict command-policy guard heuristics are disabled.");
  }
  const improvementProposals = config.options.improvementProposals;
  if (improvementProposals.enabled) {
    notes.push(
      `Workflow option options.improvementProposals is enabled: during its configured workflows, capture up to ${improvementProposals.maxCandidates} non-blocking improvement candidate(s), report them (or \`None\`) in the final report, ask the user which to create, and create only user-confirmed issues per ${improvementProposalsPolicyPath(improvementProposals)} (creationFlow: ${improvementProposals.creationFlow}).`,
    );
  }
  notes.push(...(input.operatingNotes ?? []));
  notes.push(...(input.integrityWarnings ?? []));
  return notes.join(" ");
}

export function missingConfiguredFiles(projectDir: string, config: FactoryConfig): string[] {
  const missing = new Set<string>();
  for (const entry of config.worktree.copyFiles) {
    if (!existsSync(path.join(projectDir, entry.to))) missing.add(entry.to);
  }
  return [...missing];
}
