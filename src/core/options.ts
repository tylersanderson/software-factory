import { FACTORY_LIFECYCLE_LABELS, validateRelativePath } from "./config.js";
import { FactoryError } from "./errors.js";
import { isRecord } from "./json-util.js";
import { FACTORY_SKILLS, type FactorySkillName } from "./skills.js";

/**
 * Extensible workflow-option framework.
 *
 * `.factory/config.json` may declare a top-level `options` object. Every known
 * option uses an `{ enabled: boolean, ... }` shape and defaults to fully
 * disabled, so omitting `options` produces zero behavior change. Unknown option
 * keys fail closed: a misspelled or unsupported option is a configuration
 * error, never a silently ignored hint. The `.factory/config.local.json`
 * machine overlay cannot override `options`.
 */

export const IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH =
  ".factory/policies/improvement-proposals.md";

export const IMPROVEMENT_PROPOSALS_MAX_CANDIDATES_LIMIT = 10;

export interface ImprovementProposalsOption {
  enabled: boolean;
  maxCandidates: number;
  workflows: FactorySkillName[];
  creationFlow: "draft" | "spec";
  dedupeOpenIssues: boolean;
  defaultLabels: string[];
  policyPath?: string;
}

export interface FactoryOptions {
  improvementProposals: ImprovementProposalsOption;
}

export const DEFAULT_IMPROVEMENT_PROPOSALS_OPTION: ImprovementProposalsOption = {
  enabled: false,
  maxCandidates: 3,
  workflows: [...FACTORY_SKILLS],
  creationFlow: "draft",
  dedupeOpenIssues: true,
  defaultLabels: [],
};

export const DEFAULT_OPTIONS: FactoryOptions = {
  improvementProposals: DEFAULT_IMPROVEMENT_PROPOSALS_OPTION,
};

export const WORKFLOW_OPTION_KEYS = ["improvementProposals"] as const;
export type WorkflowOptionKey = (typeof WORKFLOW_OPTION_KEYS)[number];

function readBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    throw new FactoryError("CONFIG_INVALID", `${field} must be a boolean`);
  return value;
}

function readStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new FactoryError("CONFIG_INVALID", `${field} must be an array of strings`);
  }
  return value as string[];
}

function assertAllowedKeys(
  objectValue: Record<string, unknown>,
  allowed: readonly string[],
  objectName: string,
): void {
  for (const key of Object.keys(objectValue)) {
    if (!allowed.includes(key))
      throw new FactoryError("CONFIG_INVALID", `unknown config field: ${objectName}.${key}`);
  }
}

function validateImprovementProposals(input: Record<string, unknown>): ImprovementProposalsOption {
  const field = "options.improvementProposals";
  assertAllowedKeys(
    input,
    [
      "enabled",
      "maxCandidates",
      "workflows",
      "creationFlow",
      "dedupeOpenIssues",
      "defaultLabels",
      "policyPath",
    ],
    field,
  );
  const defaults = DEFAULT_IMPROVEMENT_PROPOSALS_OPTION;

  const maxCandidates = input.maxCandidates ?? defaults.maxCandidates;
  if (
    !Number.isInteger(maxCandidates) ||
    Number(maxCandidates) < 1 ||
    Number(maxCandidates) > IMPROVEMENT_PROPOSALS_MAX_CANDIDATES_LIMIT
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field}.maxCandidates must be an integer between 1 and ${IMPROVEMENT_PROPOSALS_MAX_CANDIDATES_LIMIT}`,
    );
  }

  const rawWorkflows = input.workflows ?? defaults.workflows;
  if (!Array.isArray(rawWorkflows)) {
    throw new FactoryError("CONFIG_INVALID", `${field}.workflows must be an array of skill names`);
  }
  const workflows: FactorySkillName[] = [];
  for (const entry of rawWorkflows) {
    if (typeof entry !== "string" || !(FACTORY_SKILLS as readonly string[]).includes(entry)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.workflows contains unsupported skill name: ${String(entry)}`,
      );
    }
    if (workflows.includes(entry as FactorySkillName)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.workflows contains duplicate skill name: ${entry}`,
      );
    }
    workflows.push(entry as FactorySkillName);
  }

  const creationFlow = input.creationFlow ?? defaults.creationFlow;
  if (creationFlow !== "draft" && creationFlow !== "spec") {
    throw new FactoryError("CONFIG_INVALID", `${field}.creationFlow must be "draft" or "spec"`);
  }

  const defaultLabels = readStringArray(input.defaultLabels, `${field}.defaultLabels`);
  if (new Set(defaultLabels).size !== defaultLabels.length) {
    throw new FactoryError("CONFIG_INVALID", `${field}.defaultLabels must not contain duplicates`);
  }
  for (const label of defaultLabels) {
    if (
      FACTORY_LIFECYCLE_LABELS.some(
        (lifecycle) => lifecycle.toLowerCase() === label.trim().toLowerCase(),
      )
    ) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.defaultLabels must not contain a factory lifecycle label: ${label}`,
      );
    }
  }

  const policyPath = input.policyPath;
  if (policyPath !== undefined) {
    if (typeof policyPath !== "string") {
      throw new FactoryError("CONFIG_INVALID", `${field}.policyPath must be a string`);
    }
    validateRelativePath(policyPath, `${field}.policyPath`);
  }

  return {
    enabled: readBoolean(input.enabled, `${field}.enabled`, defaults.enabled),
    maxCandidates: Number(maxCandidates),
    workflows,
    creationFlow,
    dedupeOpenIssues: readBoolean(
      input.dedupeOpenIssues,
      `${field}.dedupeOpenIssues`,
      defaults.dedupeOpenIssues,
    ),
    defaultLabels,
    ...(typeof policyPath === "string" ? { policyPath } : {}),
  };
}

interface WorkflowOptionDefinition<T> {
  validate(input: Record<string, unknown>): T;
}

const WORKFLOW_OPTION_REGISTRY: {
  [K in WorkflowOptionKey]: WorkflowOptionDefinition<FactoryOptions[K]>;
} = {
  improvementProposals: { validate: validateImprovementProposals },
};

export function validateOptions(input: Record<string, unknown>): FactoryOptions {
  for (const key of Object.keys(input)) {
    if (!(WORKFLOW_OPTION_KEYS as readonly string[]).includes(key)) {
      throw new FactoryError("CONFIG_INVALID", `unknown workflow option: options.${key}`);
    }
  }
  const improvementInput = input.improvementProposals;
  if (improvementInput !== undefined && !isRecord(improvementInput)) {
    throw new FactoryError("CONFIG_INVALID", "options.improvementProposals must be an object");
  }
  return {
    improvementProposals: WORKFLOW_OPTION_REGISTRY.improvementProposals.validate(
      isRecord(improvementInput) ? improvementInput : {},
    ),
  };
}

export function improvementProposalsPolicyPath(option: ImprovementProposalsOption): string {
  return option.policyPath ?? IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH;
}

/**
 * Concise per-option posture lines used by `sfactory config`, `sfactory
 * doctor`, and the `workflow-options` operating-contract section. Disabled
 * options produce a single quiet line so the default posture adds no noise.
 */
export function workflowOptionSummaryLines(options: FactoryOptions): string[] {
  const option = options.improvementProposals;
  if (!option.enabled) return ["options.improvementProposals: disabled"];
  return [
    `options.improvementProposals: enabled (maxCandidates ${option.maxCandidates}; creationFlow ${option.creationFlow}; dedupeOpenIssues ${option.dedupeOpenIssues ? "on" : "off"}; workflows ${option.workflows.join(", ") || "none"}; defaultLabels ${option.defaultLabels.join(", ") || "none"}; policy ${improvementProposalsPolicyPath(option)})`,
  ];
}
