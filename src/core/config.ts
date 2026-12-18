import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "./json-util.js";
import { FactoryError } from "./errors.js";
import { packageVersion } from "./package-meta.js";
import {
  normalizedCollisionKey,
  validatePortableDirectoryName,
  validatePortablePathSegments,
} from "./portable-path.js";

export interface CopyFileConfig {
  from: string;
  to: string;
  ifMissing?: boolean;
}

interface SetupCommandCommon {
  ifFileExists?: string;
  ifMissing?: string;
  timeoutSeconds: number;
  passEnv: string[];
}

export type SetupCommandConfig =
  | (SetupCommandCommon & {
      executable: string;
      args: string[];
      shellCommand?: undefined;
    })
  | (SetupCommandCommon & {
      shellCommand: string;
      executable?: undefined;
      args?: undefined;
    });

export type AgentTarget =
  "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini" | "manual";

export interface AgentsConfig {
  targets: AgentTarget[];
  hooks: boolean;
  skills: boolean;
  instructions: boolean;
}

export interface ProviderConfig {
  type: "github";
  remote: string;
  fetch: boolean;
}

export interface LayoutConfig {
  worktreeParent: string;
  issueName: string;
  prName: string;
}

export interface PortsConfig {
  primary: number;
  issueBase: number;
  prBase: number;
  modulo: number;
}

export interface FactoryConfig {
  schemaVersion: 3;
  agents: AgentsConfig;
  provider: ProviderConfig;
  layout: LayoutConfig;
  ports: PortsConfig;
  baseBranch: string;
  verifyCommand: string;
  verificationGuidance: string[];
  projectDocs: string[];
  worktree: {
    copyFiles: CopyFileConfig[];
    setupCommands: SetupCommandConfig[];
    prCheckout: "never" | "trusted-authors" | "any-author";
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

export function factoryConfigSchemaUrl(version = packageVersion()): string {
  return `https://raw.githubusercontent.com/tylersanderson/software-factory/v${version}/assets/schema/factory-config.schema.json`;
}

export const FACTORY_CONFIG_SCHEMA_URL = factoryConfigSchemaUrl();

export const DEFAULT_PORTS: PortsConfig = {
  primary: 3100,
  issueBase: 3101,
  prBase: 3201,
  modulo: 90,
};

export const DEFAULT_CONFIG: FactoryConfig = {
  schemaVersion: 3,
  agents: {
    targets: ["devin"],
    hooks: true,
    skills: true,
    instructions: true,
  },
  provider: {
    type: "github",
    remote: "origin",
    fetch: true,
  },
  layout: {
    worktreeParent: "..",
    issueName: "{repo}-wt-{number}",
    prName: "{repo}-wt-pr-{number}",
  },
  ports: DEFAULT_PORTS,
  baseBranch: "main",
  verifyCommand: "",
  verificationGuidance: [],
  projectDocs: ["AGENTS.md"],
  worktree: {
    copyFiles: [],
    setupCommands: [],
    prCheckout: "trusted-authors",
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
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`${field} must be a relative path inside the project`);
  }
  validatePortablePathSegments(value, field);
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
  const copyFiles = copyFilesRaw.map((entry, index) => {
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
  const destinationOwners = new Map<string, number>();
  for (const [index, entry] of copyFiles.entries()) {
    const key = normalizedCollisionKey(entry.to);
    const existing = destinationOwners.get(key);
    if (existing !== undefined) {
      throw new Error(
        `worktree.copyFiles[${index}].to collides with worktree.copyFiles[${existing}].to after separator, Unicode-normalization, and case normalization`,
      );
    }
    destinationOwners.set(key, index);
  }
  return copyFiles;
}

function validateSetupCommands(worktreeInput: Record<string, unknown>): SetupCommandConfig[] {
  const setupRaw = worktreeInput.setupCommands ?? [];
  if (!Array.isArray(setupRaw)) throw new Error("worktree.setupCommands must be an array");
  return setupRaw.map((entry, index) => {
    const field = `worktree.setupCommands[${index}]`;
    if (!isRecord(entry)) throw new Error(`${field} must be an object`);
    if (entry.command !== undefined) {
      throw new Error(
        `${field}.command was removed in schemaVersion 2; use executable plus args, or shellCommand when shell interpretation is intentional`,
      );
    }
    assertAllowedKeys(
      entry,
      [
        "executable",
        "args",
        "shellCommand",
        "ifFileExists",
        "ifMissing",
        "timeoutSeconds",
        "passEnv",
      ],
      field,
    );

    const executableValue = entry.executable;
    const shellCommandValue = entry.shellCommand;
    const hasExecutable = typeof executableValue === "string";
    const hasShellCommand = typeof shellCommandValue === "string";
    if (hasExecutable === hasShellCommand) {
      throw new Error(`${field} must contain exactly one of executable or shellCommand`);
    }
    if (hasExecutable && !executableValue.trim()) {
      throw new Error(`${field}.executable must not be empty`);
    }
    if (hasShellCommand && !shellCommandValue.trim()) {
      throw new Error(`${field}.shellCommand must not be empty`);
    }

    const args = entry.args === undefined ? [] : readStringArray(entry.args, `${field}.args`);
    if (hasShellCommand && entry.args !== undefined) {
      throw new Error(`${field}.args is not allowed with shellCommand`);
    }

    const timeoutSeconds = entry.timeoutSeconds ?? 600;
    if (
      !Number.isInteger(timeoutSeconds) ||
      Number(timeoutSeconds) < 1 ||
      Number(timeoutSeconds) > 3600
    ) {
      throw new Error(`${field}.timeoutSeconds must be an integer between 1 and 3600`);
    }

    const passEnv = readStringArray(entry.passEnv, `${field}.passEnv`);
    for (const name of passEnv) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(`${field}.passEnv contains invalid environment variable name: ${name}`);
      }
    }

    const common: {
      ifFileExists?: string;
      ifMissing?: string;
      timeoutSeconds: number;
      passEnv: string[];
    } = {
      timeoutSeconds: Number(timeoutSeconds),
      passEnv,
    };
    if (entry.ifFileExists !== undefined) {
      if (typeof entry.ifFileExists !== "string") {
        throw new Error(`${field}.ifFileExists must be a string`);
      }
      validateRelativePath(entry.ifFileExists, `${field}.ifFileExists`);
      common.ifFileExists = entry.ifFileExists;
    }
    if (entry.ifMissing !== undefined) {
      if (typeof entry.ifMissing !== "string") {
        throw new Error(`${field}.ifMissing must be a string`);
      }
      validateRelativePath(entry.ifMissing, `${field}.ifMissing`);
      common.ifMissing = entry.ifMissing;
    }

    if (typeof executableValue === "string") {
      return {
        ...common,
        executable: executableValue,
        args,
      };
    }
    if (typeof shellCommandValue === "string") {
      return {
        ...common,
        shellCommand: shellCommandValue,
      };
    }
    throw new Error(`${field} must contain exactly one of executable or shellCommand`);
  });
}

function validatePrCheckout(
  worktreeInput: Record<string, unknown>,
): FactoryConfig["worktree"]["prCheckout"] {
  const prCheckout = worktreeInput.prCheckout ?? "trusted-authors";
  if (
    typeof prCheckout !== "string" ||
    !["never", "trusted-authors", "any-author"].includes(prCheckout)
  ) {
    throw new Error('worktree.prCheckout must be "never", "trusted-authors", or "any-author"');
  }
  return prCheckout as FactoryConfig["worktree"]["prCheckout"];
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

function readBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
  return value;
}

function validateAgents(input: Record<string, unknown>): AgentsConfig {
  assertAllowedKeys(input, ["targets", "hooks", "skills", "instructions"], "agents");
  const rawTargets = input.targets ?? DEFAULT_CONFIG.agents.targets;
  if (!Array.isArray(rawTargets)) throw new Error("agents.targets must be an array");
  const validTargets = new Set<AgentTarget>([
    "devin",
    "claude",
    "codex",
    "cursor",
    "windsurf",
    "gemini",
    "manual",
  ]);
  const targets: AgentTarget[] = [];
  for (const target of rawTargets) {
    if (typeof target !== "string" || !validTargets.has(target as AgentTarget)) {
      throw new Error(`agents.targets contains unsupported target: ${String(target)}`);
    }
    if (targets.includes(target as AgentTarget)) {
      throw new Error(`agents.targets contains duplicate target: ${target}`);
    }
    targets.push(target as AgentTarget);
  }
  return {
    targets,
    hooks: readBoolean(input.hooks, "agents.hooks", DEFAULT_CONFIG.agents.hooks),
    skills: readBoolean(input.skills, "agents.skills", DEFAULT_CONFIG.agents.skills),
    instructions: readBoolean(
      input.instructions,
      "agents.instructions",
      DEFAULT_CONFIG.agents.instructions,
    ),
  };
}

function validateProvider(input: Record<string, unknown>): ProviderConfig {
  assertAllowedKeys(input, ["type", "remote", "fetch"], "provider");
  const type = input.type ?? DEFAULT_CONFIG.provider.type;
  if (type !== "github") {
    throw new Error('provider.type must be "github"; other hosting providers are not implemented');
  }
  const remote = optionalString(input.remote, "provider.remote", DEFAULT_CONFIG.provider.remote);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) {
    throw new Error("provider.remote must be a valid git remote name");
  }
  return {
    type: "github",
    remote,
    fetch: readBoolean(input.fetch, "provider.fetch", DEFAULT_CONFIG.provider.fetch),
  };
}

function validateWorktreeParent(value: string): void {
  const normalized = value.replaceAll("\\", "/");
  if (
    value.length === 0 ||
    value.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((part) => part.length === 0) ||
    (normalized !== ".." && !normalized.startsWith("../"))
  ) {
    throw new Error(
      "layout.worktreeParent must be a relative POSIX-style path outside the primary checkout",
    );
  }
  validatePortablePathSegments(value, "layout.worktreeParent", { allowParentTraversal: true });
}

function validateNameTemplate(value: string, field: string): string {
  if (!value.includes("{number}")) throw new Error(`${field} must contain {number}`);
  const unknownTokens = value
    .match(/\{[^{}]+\}/g)
    ?.filter((token) => token !== "{number}" && token !== "{repo}");
  if (unknownTokens && unknownTokens.length > 0) {
    throw new Error(`${field} contains unsupported token: ${unknownTokens[0]}`);
  }
  const rendered = value.replaceAll("{repo}", "repo").replaceAll("{number}", "1");
  validatePortableDirectoryName(rendered, field);
  return value;
}

function validateLayout(input: Record<string, unknown>): LayoutConfig {
  assertAllowedKeys(input, ["worktreeParent", "issueName", "prName"], "layout");
  const worktreeParent = optionalString(
    input.worktreeParent,
    "layout.worktreeParent",
    DEFAULT_CONFIG.layout.worktreeParent,
  );
  validateWorktreeParent(worktreeParent);
  const issueName = validateNameTemplate(
    optionalString(input.issueName, "layout.issueName", DEFAULT_CONFIG.layout.issueName),
    "layout.issueName",
  );
  const prName = validateNameTemplate(
    optionalString(input.prName, "layout.prName", DEFAULT_CONFIG.layout.prName),
    "layout.prName",
  );
  if (issueName === prName) {
    throw new Error("layout.issueName and layout.prName must not render the same directory name");
  }
  return { worktreeParent, issueName, prName };
}

function validatePort(value: unknown, field: string): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(`${field} must be an integer TCP port between 1 and 65535`);
  }
  return Number(value);
}

function validatePorts(input: Record<string, unknown>): PortsConfig {
  assertAllowedKeys(input, ["primary", "issueBase", "prBase", "modulo"], "ports");
  const ports = {
    primary: validatePort(input.primary ?? DEFAULT_CONFIG.ports.primary, "ports.primary"),
    issueBase: validatePort(input.issueBase ?? DEFAULT_CONFIG.ports.issueBase, "ports.issueBase"),
    prBase: validatePort(input.prBase ?? DEFAULT_CONFIG.ports.prBase, "ports.prBase"),
    modulo: validatePort(input.modulo ?? DEFAULT_CONFIG.ports.modulo, "ports.modulo"),
  };
  if (ports.modulo > 1000) throw new Error("ports.modulo must be at most 1000");
  if (ports.issueBase + ports.modulo - 1 > 65535) {
    throw new Error("ports.issueBase plus ports.modulo exceeds the TCP port range");
  }
  if (ports.prBase + ports.modulo - 1 > 65535) {
    throw new Error("ports.prBase plus ports.modulo exceeds the TCP port range");
  }
  const issueStart = ports.issueBase;
  const issueEnd = ports.issueBase + ports.modulo - 1;
  const prStart = ports.prBase;
  const prEnd = ports.prBase + ports.modulo - 1;
  if (issueStart <= prEnd && prStart <= issueEnd) {
    throw new Error("ports issue and PR ranges must not overlap");
  }
  if (ports.primary >= issueStart && ports.primary <= issueEnd) {
    throw new Error("ports.primary must not overlap the issue port range");
  }
  if (ports.primary >= prStart && ports.primary <= prEnd) {
    throw new Error("ports.primary must not overlap the PR port range");
  }
  return ports;
}

const ALLOWED_TOP_LEVEL = new Set([
  "$schema",
  "schemaVersion",
  "agents",
  "provider",
  "layout",
  "ports",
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
  if (input.schemaVersion === 1) {
    throw new Error(
      "schemaVersion 1 is unsupported; migrate worktree.setupCommands entries to executable/args or explicit shellCommand objects, then use schemaVersion 3",
    );
  }
  if (input.schemaVersion !== 2 && input.schemaVersion !== 3) {
    throw new Error("schemaVersion must be 2 or 3; schemaVersion 2 is accepted as legacy input");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) throw new Error(`unknown config field: ${key}`);
  }

  const agentsInput = sectionObject(input, "agents");
  const providerInput = sectionObject(input, "provider");
  const layoutInput = sectionObject(input, "layout");
  const portsInput = sectionObject(input, "ports");
  const worktreeInput = sectionObject(input, "worktree");
  const riskInput = sectionObject(input, "risk");
  const maintenanceInput = sectionObject(input, "maintenance");
  const reviewInput = sectionObject(input, "review");
  assertAllowedKeys(
    worktreeInput,
    ["copyFiles", "setupCommands", "prCheckout", "prSetup", "trustedPrAuthors"],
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
    schemaVersion: 3,
    agents: validateAgents(agentsInput),
    provider: validateProvider(providerInput),
    layout: validateLayout(layoutInput),
    ports: validatePorts(portsInput),
    baseBranch: validateBaseBranch(input),
    verifyCommand: optionalString(input.verifyCommand, "verifyCommand", ""),
    verificationGuidance: readStringArray(input.verificationGuidance, "verificationGuidance"),
    projectDocs: validateProjectDocs(input),
    worktree: {
      copyFiles: validateCopyFiles(worktreeInput),
      setupCommands: validateSetupCommands(worktreeInput),
      prCheckout: validatePrCheckout(worktreeInput),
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
    throw new FactoryError(
      "CONFIG_INVALID",
      `Failed to parse ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  try {
    return validateConfig(parsed);
  } catch (error) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `Invalid ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
