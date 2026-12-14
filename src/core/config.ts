import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "./json-util.js";

export interface CopyFileConfig {
  from: string;
  to: string;
  ifMissing?: boolean;
}

export interface SetupCommandConfig {
  command: string;
  ifFileExists?: string;
  ifMissing?: string;
}

export interface FactoryConfig {
  schemaVersion: 1;
  baseBranch: string;
  verifyCommand: string;
  verificationGuidance: string[];
  projectDocs: string[];
  worktree: {
    copyFiles: CopyFileConfig[];
    setupCommands: SetupCommandConfig[];
    prSetup: "never" | "trusted-authors" | "always";
    trustedPrAuthors: string[];
  };
  risk: {
    label: string;
    paths: string[];
  };
  maintenance: {
    notesPath?: string;
  };
  review: {
    required: boolean;
    skill: string;
  };
  maxRepairCycles: number;
}

export const DEFAULT_CONFIG: FactoryConfig = {
  schemaVersion: 1,
  baseBranch: "main",
  verifyCommand: "",
  verificationGuidance: [],
  projectDocs: ["AGENTS.md"],
  worktree: {
    copyFiles: [],
    setupCommands: [],
    prSetup: "never",
    trustedPrAuthors: [],
  },
  risk: {
    label: "risk:high",
    paths: [],
  },
  maintenance: {},
  review: {
    required: true,
    skill: "factory-review",
  },
  maxRepairCycles: 3,
};

function readStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value as string[];
}

function optionalString(value: unknown, field: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  return value;
}

function validateRelativePath(value: string, field: string): void {
  const normalized = value.replaceAll("\\", "/");
  if (
    value.length === 0 ||
    value.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`${field} must be a relative path inside the project`);
  }
}

function validateFilePath(value: string, field: string): void {
  validateRelativePath(value, field);
  if (value === "." || value.endsWith("/") || value.endsWith("\\")) {
    throw new Error(`${field} must be a file path inside the project`);
  }
}

function assertAllowedKeys(
  objectValue: Record<string, unknown>,
  allowed: readonly string[],
  objectName: string,
): void {
  for (const key of Object.keys(objectValue)) {
    if (!allowed.includes(key)) throw new Error(`unknown config field: ${objectName}.${key}`);
  }
}

function validateCopyFiles(worktreeInput: Record<string, unknown>): CopyFileConfig[] {
  const copyFilesRaw = worktreeInput.copyFiles ?? [];
  if (!Array.isArray(copyFilesRaw)) throw new Error("worktree.copyFiles must be an array");
  return copyFilesRaw.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.from !== "string" || typeof entry.to !== "string") {
      throw new Error(`worktree.copyFiles[${index}] must contain string from and to fields`);
    }
    assertAllowedKeys(entry, ["from", "to", "ifMissing"], `worktree.copyFiles[${index}]`);
    if (entry.ifMissing !== undefined && typeof entry.ifMissing !== "boolean") {
      throw new Error(`worktree.copyFiles[${index}].ifMissing must be a boolean`);
    }
    validateFilePath(entry.from, `worktree.copyFiles[${index}].from`);
    validateFilePath(entry.to, `worktree.copyFiles[${index}].to`);
    return {
      from: entry.from,
      to: entry.to,
      ifMissing: entry.ifMissing === undefined ? true : entry.ifMissing,
    };
  });
}

function validateSetupCommands(worktreeInput: Record<string, unknown>): SetupCommandConfig[] {
  const setupRaw = worktreeInput.setupCommands ?? [];
  if (!Array.isArray(setupRaw)) throw new Error("worktree.setupCommands must be an array");
  return setupRaw.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.command !== "string") {
      throw new Error(`worktree.setupCommands[${index}] must contain a string command`);
    }
    assertAllowedKeys(
      entry,
      ["command", "ifFileExists", "ifMissing"],
      `worktree.setupCommands[${index}]`,
    );
    if (!entry.command.trim()) {
      throw new Error(`worktree.setupCommands[${index}].command must not be empty`);
    }
    const result: SetupCommandConfig = { command: entry.command };
    if (entry.ifFileExists !== undefined) {
      if (typeof entry.ifFileExists !== "string") {
        throw new Error(`worktree.setupCommands[${index}].ifFileExists must be a string`);
      }
      validateRelativePath(entry.ifFileExists, `worktree.setupCommands[${index}].ifFileExists`);
      result.ifFileExists = entry.ifFileExists;
    }
    if (entry.ifMissing !== undefined) {
      if (typeof entry.ifMissing !== "string") {
        throw new Error(`worktree.setupCommands[${index}].ifMissing must be a string`);
      }
      validateRelativePath(entry.ifMissing, `worktree.setupCommands[${index}].ifMissing`);
      result.ifMissing = entry.ifMissing;
    }
    return result;
  });
}

function validatePrSetup(
  worktreeInput: Record<string, unknown>,
): FactoryConfig["worktree"]["prSetup"] {
  const prSetup = worktreeInput.prSetup ?? "never";
  if (typeof prSetup !== "string" || !["never", "trusted-authors", "always"].includes(prSetup)) {
    throw new Error('worktree.prSetup must be "never", "trusted-authors", or "always"');
  }
  return prSetup as FactoryConfig["worktree"]["prSetup"];
}

function validateBaseBranch(input: Record<string, unknown>): string {
  const baseBranch = optionalString(input.baseBranch, "baseBranch", DEFAULT_CONFIG.baseBranch);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(baseBranch) || baseBranch.includes("..")) {
    throw new Error("baseBranch contains unsupported characters");
  }
  return baseBranch;
}

function validateProjectDocs(input: Record<string, unknown>): string[] {
  const projectDocs =
    input.projectDocs === undefined
      ? DEFAULT_CONFIG.projectDocs
      : readStringArray(input.projectDocs, "projectDocs");
  for (const [index, doc] of projectDocs.entries()) {
    validateRelativePath(doc, `projectDocs[${index}]`);
  }
  return projectDocs;
}

function validateMaxRepairCycles(input: Record<string, unknown>): number {
  const maxRepairCycles = input.maxRepairCycles ?? DEFAULT_CONFIG.maxRepairCycles;
  if (!Number.isInteger(maxRepairCycles) || Number(maxRepairCycles) < 1) {
    throw new Error("maxRepairCycles must be a positive integer");
  }
  return Number(maxRepairCycles);
}

const ALLOWED_TOP_LEVEL = new Set([
  "$schema",
  "schemaVersion",
  "baseBranch",
  "verifyCommand",
  "verificationGuidance",
  "projectDocs",
  "worktree",
  "risk",
  "maintenance",
  "review",
  "maxRepairCycles",
]);

function sectionObject(input: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = input[field];
  if (value !== undefined && !isRecord(value)) throw new Error(`${field} must be an object`);
  return isRecord(value) ? value : {};
}

export function validateConfig(input: unknown): FactoryConfig {
  if (!isRecord(input)) throw new Error("factory config must be a JSON object");
  if (input.schemaVersion !== 1) throw new Error("schemaVersion must be 1");
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) throw new Error(`unknown config field: ${key}`);
  }

  const worktreeInput = sectionObject(input, "worktree");
  const riskInput = sectionObject(input, "risk");
  const maintenanceInput = sectionObject(input, "maintenance");
  const reviewInput = sectionObject(input, "review");
  assertAllowedKeys(
    worktreeInput,
    ["copyFiles", "setupCommands", "prSetup", "trustedPrAuthors"],
    "worktree",
  );
  assertAllowedKeys(riskInput, ["label", "paths"], "risk");
  assertAllowedKeys(maintenanceInput, ["notesPath"], "maintenance");
  assertAllowedKeys(reviewInput, ["required", "skill"], "review");

  const notesPath = maintenanceInput.notesPath;
  if (notesPath !== undefined && typeof notesPath !== "string") {
    throw new Error("maintenance.notesPath must be a string");
  }
  if (typeof notesPath === "string") validateRelativePath(notesPath, "maintenance.notesPath");

  if (reviewInput.required !== undefined && typeof reviewInput.required !== "boolean") {
    throw new Error("review.required must be a boolean");
  }

  const riskLabel = optionalString(riskInput.label, "risk.label", DEFAULT_CONFIG.risk.label);
  if (!riskLabel.trim()) throw new Error("risk.label must not be empty");
  const reviewSkill = optionalString(
    reviewInput.skill,
    "review.skill",
    DEFAULT_CONFIG.review.skill,
  );
  if (!reviewSkill.trim()) throw new Error("review.skill must not be empty");

  return {
    schemaVersion: 1,
    baseBranch: validateBaseBranch(input),
    verifyCommand: optionalString(input.verifyCommand, "verifyCommand", ""),
    verificationGuidance: readStringArray(input.verificationGuidance, "verificationGuidance"),
    projectDocs: validateProjectDocs(input),
    worktree: {
      copyFiles: validateCopyFiles(worktreeInput),
      setupCommands: validateSetupCommands(worktreeInput),
      prSetup: validatePrSetup(worktreeInput),
      trustedPrAuthors: readStringArray(
        worktreeInput.trustedPrAuthors,
        "worktree.trustedPrAuthors",
      ),
    },
    risk: {
      label: riskLabel,
      paths: readStringArray(riskInput.paths, "risk.paths"),
    },
    maintenance: {
      ...(typeof notesPath === "string" ? { notesPath } : {}),
    },
    review: {
      required: reviewInput.required === undefined ? true : reviewInput.required,
      skill: reviewSkill,
    },
    maxRepairCycles: validateMaxRepairCycles(input),
  };
}

export function configPathFor(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "config.json");
}

export function loadConfig(projectRoot: string): FactoryConfig {
  const configPath = configPathFor(projectRoot);
  if (!existsSync(configPath)) return structuredClone(DEFAULT_CONFIG);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Failed to parse ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return validateConfig(parsed);
}
