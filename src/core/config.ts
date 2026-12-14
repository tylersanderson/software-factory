import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

export function validateConfig(input: unknown): FactoryConfig {
  if (!isRecord(input)) throw new Error("factory config must be a JSON object");
  if (input.schemaVersion !== 1) throw new Error("schemaVersion must be 1");
  const allowedTopLevel = new Set([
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
  for (const key of Object.keys(input)) {
    if (!allowedTopLevel.has(key)) throw new Error(`unknown config field: ${key}`);
  }

  for (const field of ["worktree", "risk", "maintenance", "review"] as const) {
    if (input[field] !== undefined && !isRecord(input[field])) {
      throw new Error(`${field} must be an object`);
    }
  }
  const worktreeInput = isRecord(input.worktree) ? input.worktree : {};
  const riskInput = isRecord(input.risk) ? input.risk : {};
  const maintenanceInput = isRecord(input.maintenance) ? input.maintenance : {};
  const reviewInput = isRecord(input.review) ? input.review : {};
  for (const [objectName, objectValue, allowed] of [
    [
      "worktree",
      worktreeInput,
      new Set(["copyFiles", "setupCommands", "prSetup", "trustedPrAuthors"]),
    ],
    ["risk", riskInput, new Set(["label", "paths"])],
    ["maintenance", maintenanceInput, new Set(["notesPath"])],
    ["review", reviewInput, new Set(["required", "skill"])],
  ] as const) {
    for (const key of Object.keys(objectValue)) {
      if (!allowed.has(key)) throw new Error(`unknown config field: ${objectName}.${key}`);
    }
  }

  const copyFilesRaw = worktreeInput.copyFiles ?? [];
  if (!Array.isArray(copyFilesRaw)) throw new Error("worktree.copyFiles must be an array");
  const copyFiles = copyFilesRaw.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.from !== "string" || typeof entry.to !== "string") {
      throw new Error(`worktree.copyFiles[${index}] must contain string from and to fields`);
    }
    for (const key of Object.keys(entry)) {
      if (!["from", "to", "ifMissing"].includes(key)) {
        throw new Error(`unknown config field: worktree.copyFiles[${index}].${key}`);
      }
    }
    if (entry.ifMissing !== undefined && typeof entry.ifMissing !== "boolean") {
      throw new Error(`worktree.copyFiles[${index}].ifMissing must be a boolean`);
    }
    validateRelativePath(entry.from, `worktree.copyFiles[${index}].from`);
    validateRelativePath(entry.to, `worktree.copyFiles[${index}].to`);
    return {
      from: entry.from,
      to: entry.to,
      ifMissing: entry.ifMissing === undefined ? true : entry.ifMissing,
    };
  });

  const setupRaw = worktreeInput.setupCommands ?? [];
  if (!Array.isArray(setupRaw)) throw new Error("worktree.setupCommands must be an array");
  const setupCommands = setupRaw.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.command !== "string") {
      throw new Error(`worktree.setupCommands[${index}] must contain a string command`);
    }
    for (const key of Object.keys(entry)) {
      if (!["command", "ifFileExists", "ifMissing"].includes(key)) {
        throw new Error(`unknown config field: worktree.setupCommands[${index}].${key}`);
      }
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

  const prSetup = worktreeInput.prSetup ?? "never";
  if (typeof prSetup !== "string" || !["never", "trusted-authors", "always"].includes(prSetup)) {
    throw new Error('worktree.prSetup must be "never", "trusted-authors", or "always"');
  }

  const maxRepairCycles = input.maxRepairCycles ?? DEFAULT_CONFIG.maxRepairCycles;
  if (!Number.isInteger(maxRepairCycles) || Number(maxRepairCycles) < 1) {
    throw new Error("maxRepairCycles must be a positive integer");
  }

  const notesPath = maintenanceInput.notesPath;
  if (notesPath !== undefined && typeof notesPath !== "string") {
    throw new Error("maintenance.notesPath must be a string");
  }

  if (reviewInput.required !== undefined && typeof reviewInput.required !== "boolean") {
    throw new Error("review.required must be a boolean");
  }

  const validatedBaseBranch = optionalString(
    input.baseBranch,
    "baseBranch",
    DEFAULT_CONFIG.baseBranch,
  );
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(validatedBaseBranch) ||
    validatedBaseBranch.includes("..")
  ) {
    throw new Error("baseBranch contains unsupported characters");
  }

  const projectDocs =
    input.projectDocs === undefined
      ? DEFAULT_CONFIG.projectDocs
      : readStringArray(input.projectDocs, "projectDocs");
  for (const [index, doc] of projectDocs.entries()) {
    validateRelativePath(doc, `projectDocs[${index}]`);
  }
  if (typeof notesPath === "string") validateRelativePath(notesPath, "maintenance.notesPath");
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
    baseBranch: validatedBaseBranch,
    verifyCommand: optionalString(input.verifyCommand, "verifyCommand", ""),
    verificationGuidance: readStringArray(input.verificationGuidance, "verificationGuidance"),
    projectDocs,
    worktree: {
      copyFiles,
      setupCommands,
      prSetup: prSetup as FactoryConfig["worktree"]["prSetup"],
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
    maxRepairCycles: Number(maxRepairCycles),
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
