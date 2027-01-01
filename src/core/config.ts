import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "./json-util.js";
import { FactoryError, factoryErrorCode } from "./errors.js";
import { DEFAULT_OPTIONS, validateOptions, type FactoryOptions } from "./options.js";
import {
  normalizedCollisionKey,
  validatePortableDirectoryName,
  validatePortablePathSegments,
} from "./portable-path.js";

export const FACTORY_CONFIG_SCHEMA_VERSION = 1;

export const FACTORY_LIFECYCLE_LABELS = [
  "factory:draft",
  "factory:ready",
  "factory:in-progress",
  "factory:in-review",
  "factory:needs-human",
  "factory:failed",
] as const;
export type FactoryLifecycleLabel = (typeof FACTORY_LIFECYCLE_LABELS)[number];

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

export type CommandConfig =
  | {
      executable: string;
      args: string[];
      shellCommand?: undefined;
    }
  | {
      shellCommand: string;
      executable?: undefined;
      args?: undefined;
    };

export type SetupCommandConfig = SetupCommandCommon & CommandConfig;

export type ScopedVerifyCommandConfig = CommandConfig;

export interface PathScopeConfig {
  verifyCommand: ScopedVerifyCommandConfig;
  setupCommands: SetupCommandConfig[];
}

export type PathScopesConfig = Record<string, PathScopeConfig>;

export type AgentTarget =
  "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini" | "manual";

export type InstallMode = "linked" | "vendored";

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

export interface SecurityConfig {
  lifecycleMode: "strict" | "advisory";
  readyApprovers: string[];
  prExecutionMode: "isolated" | "host";
  strictCommandPolicy: boolean;
  approvedModels: string[];
  extendedHooks: boolean;
}

export interface IsolationConfig {
  provider: "none" | "docker" | "podman" | "custom";
  image: string;
  network: "none" | "bridge";
  pull: "never" | "missing";
  readOnlyRootfs: boolean;
  memory: string;
  tmpfsSize: string;
  pidsLimit: number;
  timeoutSeconds: number;
  customRunner: {
    executable: string;
    args: string[];
  };
}

export interface VerifyConfig {
  timeoutSeconds: number;
  passEnv: string[];
}

export type ProjectDocumentRetrieval = "upfront" | "on-demand";

export type ProjectDocumentConfig =
  | {
      path: string;
      retrieval: "upfront";
    }
  | {
      path: string;
      retrieval: "on-demand";
      trigger: string;
      cue: string;
    };

export const FACTORY_RUNTIME_COMPATIBILITY_FEATURES = [
  "project-docs-object-form",
  "security-approved-models",
  "security-extended-hooks",
  "workflow-options",
] as const;
export type FactoryRuntimeCompatibilityFeature =
  (typeof FACTORY_RUNTIME_COMPATIBILITY_FEATURES)[number];

export interface RuntimeCompatibilityConfig {
  requiredFeatures: FactoryRuntimeCompatibilityFeature[];
}

export interface ConfigRuntimeCompatibilityClassification {
  isCompatibility: boolean;
  unsupportedFeatures: string[];
  legacyProjectDocsObjectForm: boolean;
}

export const RUNTIME_CONFIG_COMPATIBILITY_MARKER_PREFIX = "sfactory-config-compatibility=";

export interface FactoryConfig {
  schemaVersion: typeof FACTORY_CONFIG_SCHEMA_VERSION;
  runtimeCompatibility: RuntimeCompatibilityConfig;
  installMode: InstallMode;
  agents: AgentsConfig;
  provider: ProviderConfig;
  layout: LayoutConfig;
  ports: PortsConfig;
  baseBranch: string;
  verifyCommand: string;
  verify: VerifyConfig;
  pathScopes: PathScopesConfig;
  verificationGuidance: string[];
  projectDocs: ProjectDocumentConfig[];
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
  security: SecurityConfig;
  isolation: IsolationConfig;
  options: FactoryOptions;
}

export interface LocalConfigOverride {
  schemaVersion: typeof FACTORY_CONFIG_SCHEMA_VERSION;
  layout?: Partial<LayoutConfig>;
  ports?: Partial<PortsConfig>;
  provider?: {
    fetch?: boolean;
  };
  isolation?: {
    provider?: "docker" | "podman" | "custom";
  };
}

export interface ConfigResolution {
  config: FactoryConfig;
  configPath: string;
  localConfigPath?: string;
  localOverrides: string[];
  explicitKeys: string[];
}

/**
 * Project-local `$schema` reference written into `.factory/config.json` for
 * vendored installations. `sync` keeps `.factory/config.schema.json` in
 * lockstep with the installed package, so editor validation works offline and
 * never depends on a version-pinned remote URL.
 */
export const FACTORY_CONFIG_SCHEMA_REF = "./config.schema.json";

/**
 * `$schema` reference written into `.factory/config.json` for linked
 * installations in Node projects. The schema resolves directly from the
 * installed sfactory package, so editor validation follows `npm install`
 * updates without requiring `sfactory sync`.
 */
export const FACTORY_CONFIG_LINKED_SCHEMA_REF =
  "../node_modules/sfactory/assets/schema/factory-config.schema.json";

export const FACTORY_LOCAL_CONFIG_PATH = ".factory/config.local.json";
export const FACTORY_LOCAL_CONFIG_SCHEMA_REF = "./config.local.schema.json";
export const FACTORY_LOCAL_CONFIG_LINKED_SCHEMA_REF =
  "../node_modules/sfactory/assets/schema/factory-config.local.schema.json";

export const DEFAULT_PORTS: PortsConfig = {
  primary: 3100,
  issueBase: 3101,
  prBase: 3201,
  modulo: 90,
};

export const DEFAULT_CONFIG: FactoryConfig = {
  schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION,
  runtimeCompatibility: { requiredFeatures: [] },
  installMode: "vendored",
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
  verify: {
    timeoutSeconds: 1800,
    passEnv: [],
  },
  pathScopes: {},
  verificationGuidance: [],
  projectDocs: [{ path: "AGENTS.md", retrieval: "upfront" }],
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
  security: {
    lifecycleMode: "strict",
    readyApprovers: [],
    prExecutionMode: "isolated",
    strictCommandPolicy: true,
    approvedModels: [],
    extendedHooks: false,
  },
  isolation: {
    provider: "none",
    image: "",
    network: "none",
    pull: "missing",
    readOnlyRootfs: true,
    memory: "2g",
    tmpfsSize: "256m",
    pidsLimit: 256,
    timeoutSeconds: 1800,
    customRunner: {
      executable: "",
      args: [],
    },
  },
  options: DEFAULT_OPTIONS,
};

function readStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new FactoryError("CONFIG_INVALID", `${field} must be an array of strings`);
  }
  return value as string[];
}

function optionalString(value: unknown, field: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string")
    throw new FactoryError("CONFIG_INVALID", `${field} must be a string`);
  return value;
}

function assertNoControlCharacters(value: string, field: string): void {
  // eslint-disable-next-line no-control-regex -- prompt-rendered configuration intentionally rejects control characters.
  if (/[\u0000-\u001F\u007F]/.test(value)) {
    throw new FactoryError("CONFIG_INVALID", `${field} must not contain control characters`);
  }
}

function validatePromptString(value: string, field: string): void {
  assertNoControlCharacters(value, field);
}

function validatePromptStrings(values: string[], field: string): void {
  for (const [index, value] of values.entries()) {
    validatePromptString(value, `${field}[${index}]`);
  }
}

export function validateRelativePath(value: string, field: string): void {
  const normalized = value.replaceAll("\\", "/");
  if (
    value.length === 0 ||
    value.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new FactoryError("CONFIG_INVALID", `${field} must be a relative path inside the project`);
  }
  validatePortablePathSegments(value, field);
}

function validateFilePath(value: string, field: string): void {
  validateRelativePath(value, field);
  if (value === "." || value.endsWith("/") || value.endsWith("\\")) {
    throw new FactoryError("CONFIG_INVALID", `${field} must be a file path inside the project`);
  }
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

function validateCopyFiles(worktreeInput: Record<string, unknown>): CopyFileConfig[] {
  const copyFilesRaw = worktreeInput.copyFiles ?? [];
  if (!Array.isArray(copyFilesRaw))
    throw new FactoryError("CONFIG_INVALID", "worktree.copyFiles must be an array");
  const copyFiles = copyFilesRaw.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.from !== "string" || typeof entry.to !== "string") {
      throw new FactoryError(
        "CONFIG_INVALID",
        `worktree.copyFiles[${index}] must contain string from and to fields`,
      );
    }
    assertAllowedKeys(entry, ["from", "to", "ifMissing"], `worktree.copyFiles[${index}]`);
    if (entry.ifMissing !== undefined && typeof entry.ifMissing !== "boolean") {
      throw new FactoryError(
        "CONFIG_INVALID",
        `worktree.copyFiles[${index}].ifMissing must be a boolean`,
      );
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
      throw new FactoryError(
        "CONFIG_INVALID",
        `worktree.copyFiles[${index}].to collides with worktree.copyFiles[${existing}].to after separator, Unicode-normalization, and case normalization`,
      );
    }
    destinationOwners.set(key, index);
  }
  return copyFiles;
}

function validateSetupCommands(
  container: Record<string, unknown>,
  fieldBase = "worktree.setupCommands",
): SetupCommandConfig[] {
  const setupRaw = container.setupCommands ?? [];
  if (!Array.isArray(setupRaw))
    throw new FactoryError("CONFIG_INVALID", `${fieldBase} must be an array`);
  return setupRaw.map((entry, index) => {
    const field = `${fieldBase}[${index}]`;
    if (!isRecord(entry)) throw new FactoryError("CONFIG_INVALID", `${field} must be an object`);
    if (entry.command !== undefined) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.command is unsupported; use executable plus args, or shellCommand when shell interpretation is intentional`,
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
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field} must contain exactly one of executable or shellCommand`,
      );
    }
    if (hasExecutable && !executableValue.trim()) {
      throw new FactoryError("CONFIG_INVALID", `${field}.executable must not be empty`);
    }
    if (hasShellCommand && !shellCommandValue.trim()) {
      throw new FactoryError("CONFIG_INVALID", `${field}.shellCommand must not be empty`);
    }

    const args = entry.args === undefined ? [] : readStringArray(entry.args, `${field}.args`);
    if (hasShellCommand && entry.args !== undefined) {
      throw new FactoryError("CONFIG_INVALID", `${field}.args is not allowed with shellCommand`);
    }

    const timeoutSeconds = entry.timeoutSeconds ?? 600;
    if (
      !Number.isInteger(timeoutSeconds) ||
      Number(timeoutSeconds) < 1 ||
      Number(timeoutSeconds) > 3600
    ) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.timeoutSeconds must be an integer between 1 and 3600`,
      );
    }

    const passEnv = readStringArray(entry.passEnv, `${field}.passEnv`);
    for (const name of passEnv) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new FactoryError(
          "CONFIG_INVALID",
          `${field}.passEnv contains invalid environment variable name: ${name}`,
        );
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
        throw new FactoryError("CONFIG_INVALID", `${field}.ifFileExists must be a string`);
      }
      validateRelativePath(entry.ifFileExists, `${field}.ifFileExists`);
      common.ifFileExists = entry.ifFileExists;
    }
    if (entry.ifMissing !== undefined) {
      if (typeof entry.ifMissing !== "string") {
        throw new FactoryError("CONFIG_INVALID", `${field}.ifMissing must be a string`);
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
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field} must contain exactly one of executable or shellCommand`,
    );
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
    throw new FactoryError(
      "CONFIG_INVALID",
      'worktree.prCheckout must be "never", "trusted-authors", or "any-author"',
    );
  }
  return prCheckout as FactoryConfig["worktree"]["prCheckout"];
}

function validatePrSetup(
  worktreeInput: Record<string, unknown>,
): FactoryConfig["worktree"]["prSetup"] {
  const prSetup = worktreeInput.prSetup ?? "never";
  if (typeof prSetup !== "string" || !["never", "trusted-authors", "always"].includes(prSetup)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      'worktree.prSetup must be "never", "trusted-authors", or "always"',
    );
  }
  return prSetup as FactoryConfig["worktree"]["prSetup"];
}

function validateEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  fallback: T,
): T {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new FactoryError("CONFIG_INVALID", `${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

const APPROVED_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

function validateSecurity(input: Record<string, unknown>): SecurityConfig {
  assertAllowedKeys(
    input,
    [
      "lifecycleMode",
      "readyApprovers",
      "prExecutionMode",
      "strictCommandPolicy",
      "approvedModels",
      "extendedHooks",
    ],
    "security",
  );
  const approvedModels = readStringArray(input.approvedModels, "security.approvedModels");
  for (const [index, model] of approvedModels.entries()) {
    if (!APPROVED_MODEL_PATTERN.test(model)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `security.approvedModels[${index}] must be a compact model identifier (1-128 characters: letters, digits, and . _ : / @ + -)`,
      );
    }
  }
  if (new Set(approvedModels).size !== approvedModels.length) {
    throw new FactoryError("CONFIG_INVALID", "security.approvedModels must not contain duplicates");
  }
  const readyApprovers = readStringArray(input.readyApprovers, "security.readyApprovers");
  validatePromptStrings(readyApprovers, "security.readyApprovers");
  const normalized = readyApprovers.map((login) => login.trim());
  if (
    normalized.some(
      (login) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login) || login.endsWith("-"),
    )
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "security.readyApprovers must contain complete GitHub login names",
    );
  }
  if (new Set(normalized.map((login) => login.toLowerCase())).size !== normalized.length) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "security.readyApprovers must not contain duplicate logins",
    );
  }
  return {
    lifecycleMode: validateEnum(
      input.lifecycleMode,
      ["strict", "advisory"] as const,
      "security.lifecycleMode",
      DEFAULT_CONFIG.security.lifecycleMode,
    ),
    readyApprovers: normalized,
    prExecutionMode: validateEnum(
      input.prExecutionMode,
      ["isolated", "host"] as const,
      "security.prExecutionMode",
      DEFAULT_CONFIG.security.prExecutionMode,
    ),
    strictCommandPolicy: readBoolean(
      input.strictCommandPolicy,
      "security.strictCommandPolicy",
      DEFAULT_CONFIG.security.strictCommandPolicy,
    ),
    approvedModels,
    extendedHooks: readBoolean(
      input.extendedHooks,
      "security.extendedHooks",
      DEFAULT_CONFIG.security.extendedHooks,
    ),
  };
}

export function assertApprovedModel(
  config: Pick<FactoryConfig, "security">,
  model: string | undefined,
): void {
  const approved = config.security.approvedModels;
  if (approved.length === 0) return;
  if (model === undefined || !approved.includes(model)) {
    throw new FactoryError(
      "INVALID_INPUT",
      model === undefined
        ? "security.approvedModels is configured; a model is required and must be on the allowlist"
        : `model is not in security.approvedModels: ${model}`,
    );
  }
}

function validateIsolation(input: Record<string, unknown>): IsolationConfig {
  assertAllowedKeys(
    input,
    [
      "provider",
      "image",
      "network",
      "pull",
      "readOnlyRootfs",
      "memory",
      "tmpfsSize",
      "pidsLimit",
      "timeoutSeconds",
      "customRunner",
    ],
    "isolation",
  );
  const provider = validateEnum(
    input.provider,
    ["none", "docker", "podman", "custom"] as const,
    "isolation.provider",
    DEFAULT_CONFIG.isolation.provider,
  );
  const image = optionalString(
    input.image,
    "isolation.image",
    DEFAULT_CONFIG.isolation.image,
  ).trim();
  validatePromptString(image, "isolation.image");
  if (/\s/.test(image))
    throw new FactoryError("CONFIG_INVALID", "isolation.image must not contain whitespace");
  if (image.startsWith("-") || image.includes("..")) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.image must be a normal container image reference, not an option-like or ambiguous value",
    );
  }
  if ((provider === "docker" || provider === "podman") && !image) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `isolation.image must name an explicit trusted image when provider is ${provider}`,
    );
  }
  if (provider === "none" || provider === "custom") {
    if (image) {
      // Harmless for custom runners that interpret it externally, but misleading for none/custom contract.
      throw new FactoryError(
        "CONFIG_INVALID",
        "isolation.image is only valid with docker or podman provider",
      );
    }
  }
  const network = validateEnum(
    input.network,
    ["none", "bridge"] as const,
    "isolation.network",
    DEFAULT_CONFIG.isolation.network,
  );
  const pull = validateEnum(
    input.pull,
    ["never", "missing"] as const,
    "isolation.pull",
    DEFAULT_CONFIG.isolation.pull,
  );
  const memory = optionalString(input.memory, "isolation.memory", DEFAULT_CONFIG.isolation.memory);
  if (!/^\d+(?:\.\d+)?[kmgt]b?$/i.test(memory)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.memory must use Docker-compatible memory syntax such as 512m or 2g",
    );
  }
  const tmpfsSize = optionalString(
    input.tmpfsSize,
    "isolation.tmpfsSize",
    DEFAULT_CONFIG.isolation.tmpfsSize,
  );
  if (!/^\d+(?:\.\d+)?[kmgt]b?$/i.test(tmpfsSize)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.tmpfsSize must use Docker-compatible size syntax such as 256m or 1g",
    );
  }
  const pidsLimit = input.pidsLimit ?? DEFAULT_CONFIG.isolation.pidsLimit;
  if (!Number.isInteger(pidsLimit) || Number(pidsLimit) < 16 || Number(pidsLimit) > 65536) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.pidsLimit must be an integer between 16 and 65536",
    );
  }
  const timeoutSeconds = input.timeoutSeconds ?? DEFAULT_CONFIG.isolation.timeoutSeconds;
  if (
    !Number.isInteger(timeoutSeconds) ||
    Number(timeoutSeconds) < 1 ||
    Number(timeoutSeconds) > 7200
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.timeoutSeconds must be an integer between 1 and 7200",
    );
  }
  const customInput = sectionObject(input, "customRunner");
  assertAllowedKeys(customInput, ["executable", "args"], "isolation.customRunner");
  const executable = optionalString(
    customInput.executable,
    "isolation.customRunner.executable",
    DEFAULT_CONFIG.isolation.customRunner.executable,
  ).trim();
  validatePromptString(executable, "isolation.customRunner.executable");
  const hasPathSeparator = executable.includes("/") || executable.includes("\\");
  const driveRelative = /^[A-Za-z]:/.test(executable) && !path.win32.isAbsolute(executable);
  if (
    executable &&
    ((hasPathSeparator &&
      !path.posix.isAbsolute(executable) &&
      !path.win32.isAbsolute(executable)) ||
      driveRelative)
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "isolation.customRunner.executable must be an absolute executable path or a bare command name resolved through PATH; relative executable paths are ambiguous",
    );
  }
  const args = readStringArray(customInput.args, "isolation.customRunner.args");
  validatePromptStrings(args, "isolation.customRunner.args");
  if (provider === "custom") {
    if (!executable) {
      throw new FactoryError(
        "CONFIG_INVALID",
        "isolation.customRunner.executable is required when provider is custom",
      );
    }
    if (
      !args.some((arg) => arg.includes("{worktree}")) ||
      !args.some((arg) => arg.includes("{command}"))
    ) {
      throw new FactoryError(
        "CONFIG_INVALID",
        "isolation.customRunner.args must include {worktree} and {command} placeholders when provider is custom",
      );
    }
  }
  return {
    provider,
    image,
    network,
    pull,
    readOnlyRootfs: readBoolean(
      input.readOnlyRootfs,
      "isolation.readOnlyRootfs",
      DEFAULT_CONFIG.isolation.readOnlyRootfs,
    ),
    memory,
    tmpfsSize,
    pidsLimit: Number(pidsLimit),
    timeoutSeconds: Number(timeoutSeconds),
    customRunner: { executable, args },
  };
}

function validateScopedVerifyCommand(value: unknown, field: string): ScopedVerifyCommandConfig {
  if (!isRecord(value)) throw new FactoryError("CONFIG_INVALID", `${field} must be an object`);
  assertAllowedKeys(value, ["executable", "args", "shellCommand"], field);
  const executableValue = value.executable;
  const shellCommandValue = value.shellCommand;
  const hasExecutable = typeof executableValue === "string";
  const hasShellCommand = typeof shellCommandValue === "string";
  if (hasExecutable === hasShellCommand) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field} must contain exactly one of executable or shellCommand`,
    );
  }
  if (hasExecutable && !executableValue.trim()) {
    throw new FactoryError("CONFIG_INVALID", `${field}.executable must not be empty`);
  }
  if (hasShellCommand && !shellCommandValue.trim()) {
    throw new FactoryError("CONFIG_INVALID", `${field}.shellCommand must not be empty`);
  }
  const args = value.args === undefined ? [] : readStringArray(value.args, `${field}.args`);
  if (hasShellCommand && value.args !== undefined) {
    throw new FactoryError("CONFIG_INVALID", `${field}.args is not allowed with shellCommand`);
  }
  if (hasExecutable && executableValue !== undefined) {
    return { executable: executableValue, args };
  }
  if (hasShellCommand && shellCommandValue !== undefined) {
    return { shellCommand: shellCommandValue };
  }
  throw new FactoryError("CONFIG_INVALID", `${field} must be a command object`);
}

function canonicalPathScopePrefix(key: string, field: string): string {
  validateRelativePath(key, field);
  const canonical = path.posix
    .normalize(key.replaceAll("\\", "/").normalize("NFC"))
    .replace(/\/+$/, "");
  if (!canonical || canonical === ".") {
    throw new FactoryError("CONFIG_INVALID", `${field} must name a relative path scope prefix`);
  }
  validatePortablePathSegments(canonical, field);
  return canonical;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validatePathScopes(input: Record<string, unknown>): PathScopesConfig {
  const value = input.pathScopes;
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "pathScopes must be an object mapping path prefixes to commands",
    );
  }
  const entries = Object.entries(value);
  const byCollisionKey = new Map<string, string>();
  const scopes = entries.map(([key, scopeValue]) => {
    const field = `pathScopes[${JSON.stringify(key)}]`;
    const prefix = canonicalPathScopePrefix(key, field);
    const collisionKey = prefix.toLowerCase();
    const existing = byCollisionKey.get(collisionKey);
    if (existing !== undefined) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field} collides with path scope ${JSON.stringify(existing)} after normalization`,
      );
    }
    byCollisionKey.set(collisionKey, key);
    if (!isRecord(scopeValue)) {
      throw new FactoryError("CONFIG_INVALID", `${field} must be an object`);
    }
    assertAllowedKeys(scopeValue, ["verifyCommand", "setupCommands"], field);
    return {
      prefix,
      config: {
        verifyCommand: validateScopedVerifyCommand(
          scopeValue.verifyCommand,
          `${field}.verifyCommand`,
        ),
        setupCommands: validateSetupCommands(scopeValue, `${field}.setupCommands`),
      } satisfies PathScopeConfig,
    };
  });
  scopes.sort((left, right) => compareStrings(left.prefix, right.prefix));
  return Object.fromEntries(scopes.map((scope) => [scope.prefix, scope.config]));
}

function validateVerify(input: Record<string, unknown>, isolation: IsolationConfig): VerifyConfig {
  assertAllowedKeys(input, ["timeoutSeconds", "passEnv"], "verify");
  const timeoutSeconds = input.timeoutSeconds ?? isolation.timeoutSeconds;
  if (
    !Number.isInteger(timeoutSeconds) ||
    Number(timeoutSeconds) < 1 ||
    Number(timeoutSeconds) > 7200
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "verify.timeoutSeconds must be an integer between 1 and 7200",
    );
  }
  const passEnv = readStringArray(input.passEnv, "verify.passEnv");
  for (const name of passEnv) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `verify.passEnv contains invalid environment variable name: ${name}`,
      );
    }
  }
  return { timeoutSeconds: Number(timeoutSeconds), passEnv };
}

function validateBaseBranch(input: Record<string, unknown>): string {
  const baseBranch = optionalString(input.baseBranch, "baseBranch", DEFAULT_CONFIG.baseBranch);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(baseBranch) ||
    baseBranch.includes("..") ||
    baseBranch.includes("//") ||
    baseBranch.endsWith("/") ||
    baseBranch.endsWith(".") ||
    baseBranch.split("/").some((part) => part.endsWith(".lock")) ||
    baseBranch.includes("@{")
  ) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "baseBranch contains unsupported characters or is not a valid git branch name",
    );
  }
  return baseBranch;
}

const PROJECT_DOCUMENT_PROMPT_FIELD_MAX_LENGTH = 500;

function validateProjectDocumentPromptField(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new FactoryError("CONFIG_INVALID", `${field} must be a string`);
  }
  if (!value.trim()) {
    throw new FactoryError("CONFIG_INVALID", `${field} must not be empty`);
  }
  if (Array.from(value).length > PROJECT_DOCUMENT_PROMPT_FIELD_MAX_LENGTH) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field} must be at most ${PROJECT_DOCUMENT_PROMPT_FIELD_MAX_LENGTH} characters`,
    );
  }
  validatePromptString(value, field);
  return value;
}

function validateProjectDocs(input: Record<string, unknown>): ProjectDocumentConfig[] {
  const projectDocs =
    input.projectDocs === undefined ? DEFAULT_CONFIG.projectDocs : input.projectDocs;
  if (!Array.isArray(projectDocs)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "projectDocs must be an array of strings or project document objects",
    );
  }
  return projectDocs.map((entry, index): ProjectDocumentConfig => {
    const field = `projectDocs[${index}]`;
    if (typeof entry === "string") {
      validateRelativePath(entry, field);
      return { path: entry, retrieval: "upfront" };
    }
    if (!isRecord(entry) || typeof entry.path !== "string") {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field} must be a string or an object with a string path`,
      );
    }
    assertAllowedKeys(entry, ["path", "retrieval", "trigger", "cue"], field);
    validateRelativePath(entry.path, `${field}.path`);
    if (entry.retrieval === "upfront") {
      if (entry.trigger !== undefined || entry.cue !== undefined) {
        throw new FactoryError(
          "CONFIG_INVALID",
          `${field} must not define trigger or cue when retrieval is upfront`,
        );
      }
      return { path: entry.path, retrieval: "upfront" };
    }
    if (entry.retrieval !== "on-demand") {
      throw new FactoryError(
        "CONFIG_INVALID",
        `${field}.retrieval must be either "upfront" or "on-demand"`,
      );
    }
    return {
      path: entry.path,
      retrieval: "on-demand",
      trigger: validateProjectDocumentPromptField(entry.trigger, `${field}.trigger`),
      cue: validateProjectDocumentPromptField(entry.cue, `${field}.cue`),
    };
  });
}

export function hasValidObjectFormProjectDocs(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.projectDocs)) return false;
  if (!input.projectDocs.some((entry) => isRecord(entry))) return false;
  try {
    validateProjectDocs(input);
    return true;
  } catch {
    return false;
  }
}

const RUNTIME_COMPATIBILITY_FEATURE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function validateRuntimeCompatibility(input: Record<string, unknown>): RuntimeCompatibilityConfig {
  assertAllowedKeys(input, ["requiredFeatures"], "runtimeCompatibility");
  const requiredFeatures = readStringArray(
    input.requiredFeatures,
    "runtimeCompatibility.requiredFeatures",
  );
  const seen = new Set<string>();
  for (const [index, feature] of requiredFeatures.entries()) {
    if (!RUNTIME_COMPATIBILITY_FEATURE_PATTERN.test(feature)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `runtimeCompatibility.requiredFeatures[${index}] must use a lowercase kebab-case feature identifier`,
      );
    }
    if (seen.has(feature)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `runtimeCompatibility.requiredFeatures contains duplicate feature: ${feature}`,
      );
    }
    seen.add(feature);
  }
  const unsupportedFeatures = requiredFeatures.filter(
    (feature) => !(FACTORY_RUNTIME_COMPATIBILITY_FEATURES as readonly string[]).includes(feature),
  );
  if (unsupportedFeatures.length > 0) {
    throw new FactoryError(
      "CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED",
      `runtimeCompatibility.requiredFeatures declares hook runtime feature(s) unsupported by this sfactory runtime: ${unsupportedFeatures.join(", ")}. Upgrade sfactory or correct the declaration before relying on this configuration.`,
    );
  }
  return { requiredFeatures: requiredFeatures as FactoryRuntimeCompatibilityFeature[] };
}

function declaredRuntimeCompatibilityFeatures(input: unknown): string[] | undefined {
  if (!isRecord(input)) return undefined;
  if (input.runtimeCompatibility === undefined) return [];
  if (!isRecord(input.runtimeCompatibility)) return undefined;
  if (Object.keys(input.runtimeCompatibility).some((key) => key !== "requiredFeatures")) {
    return undefined;
  }
  const raw = input.runtimeCompatibility.requiredFeatures ?? [];
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) return undefined;
  const features = raw as string[];
  if (
    features.some((feature) => !RUNTIME_COMPATIBILITY_FEATURE_PATTERN.test(feature)) ||
    new Set(features).size !== features.length
  ) {
    return undefined;
  }
  return features;
}

function hasOnlyLegacyProjectDocsCompatibilityBoundary(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.projectDocs)) return false;
  if (!hasValidObjectFormProjectDocs(input)) return false;
  const projectDocs = input.projectDocs as unknown[];
  const normalized = {
    ...input,
    projectDocs: projectDocs.map((entry) => (isRecord(entry) ? entry.path : entry)),
  };
  try {
    validateConfig(normalized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Classifies committed-config load failures using the machine-readable
 * compatibility declaration carried by the configuration itself rather than
 * parser-message substrings. The error parameter is intentionally a
 * presence-only failure signal: parser text is not trusted, and callers must
 * ensure that the failure belongs to the committed base configuration rather
 * than a local overlay or another configuration layer. This classification is
 * copied with vendored runtimes, so newer additive input can remain
 * distinguishable from malformed configuration even when the local parser no
 * longer understands that input.
 */
export function classifyConfigRuntimeCompatibility(
  error: unknown,
  input: unknown,
): ConfigRuntimeCompatibilityClassification {
  const declaredFeatures = declaredRuntimeCompatibilityFeatures(input);
  const unsupportedFeatures = (declaredFeatures ?? []).filter(
    (feature) => !(FACTORY_RUNTIME_COMPATIBILITY_FEATURES as readonly string[]).includes(feature),
  );
  const legacyProjectDocsObjectForm =
    error !== undefined &&
    error !== null &&
    declaredFeatures !== undefined &&
    hasOnlyLegacyProjectDocsCompatibilityBoundary(input);
  return {
    isCompatibility:
      error !== undefined &&
      error !== null &&
      declaredFeatures !== undefined &&
      (unsupportedFeatures.length > 0 || legacyProjectDocsObjectForm),
    unsupportedFeatures,
    legacyProjectDocsObjectForm,
  };
}

export function runtimeConfigCompatibilityMarker(
  classification: ConfigRuntimeCompatibilityClassification,
): string {
  const kind =
    classification.unsupportedFeatures.length > 0
      ? "unsupported-runtime-feature"
      : classification.legacyProjectDocsObjectForm
        ? "legacy-project-docs-boundary"
        : "unknown";
  return `${RUNTIME_CONFIG_COMPATIBILITY_MARKER_PREFIX}${kind}`;
}

function validateMaxRepairCycles(input: Record<string, unknown>): number {
  const maxRepairCycles = input.maxRepairCycles ?? DEFAULT_CONFIG.maxRepairCycles;
  if (!Number.isInteger(maxRepairCycles) || Number(maxRepairCycles) < 1) {
    throw new FactoryError("CONFIG_INVALID", "maxRepairCycles must be a positive integer");
  }
  return Number(maxRepairCycles);
}

function readBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    throw new FactoryError("CONFIG_INVALID", `${field} must be a boolean`);
  return value;
}

function validateAgents(input: Record<string, unknown>): AgentsConfig {
  assertAllowedKeys(input, ["targets", "hooks", "skills", "instructions"], "agents");
  const rawTargets = input.targets ?? DEFAULT_CONFIG.agents.targets;
  if (!Array.isArray(rawTargets))
    throw new FactoryError("CONFIG_INVALID", "agents.targets must be an array");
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
      throw new FactoryError(
        "CONFIG_INVALID",
        `agents.targets contains unsupported target: ${String(target)}`,
      );
    }
    if (targets.includes(target as AgentTarget)) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `agents.targets contains duplicate target: ${target}`,
      );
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
    throw new FactoryError(
      "CONFIG_INVALID",
      'provider.type must be "github"; other hosting providers are not implemented',
    );
  }
  const remote = optionalString(input.remote, "provider.remote", DEFAULT_CONFIG.provider.remote);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) {
    throw new FactoryError("CONFIG_INVALID", "provider.remote must be a valid git remote name");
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
    throw new FactoryError(
      "CONFIG_INVALID",
      "layout.worktreeParent must be a relative POSIX-style path outside the primary checkout",
    );
  }
  validatePortablePathSegments(value, "layout.worktreeParent", { allowParentTraversal: true });
}

function validateNameTemplate(value: string, field: string): string {
  if (!value.includes("{number}"))
    throw new FactoryError("CONFIG_INVALID", `${field} must contain {number}`);
  const unknownTokens = value
    .match(/\{[^{}]+\}/g)
    ?.filter((token) => token !== "{number}" && token !== "{repo}");
  if (unknownTokens && unknownTokens.length > 0) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field} contains unsupported token: ${unknownTokens[0]}`,
    );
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
    throw new FactoryError(
      "CONFIG_INVALID",
      "layout.issueName and layout.prName must not render the same directory name",
    );
  }
  return { worktreeParent, issueName, prName };
}

function validatePort(value: unknown, field: string): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `${field} must be an integer TCP port between 1 and 65535`,
    );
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
  if (ports.modulo > 1000)
    throw new FactoryError("CONFIG_INVALID", "ports.modulo must be at most 1000");
  if (ports.issueBase + ports.modulo - 1 > 65535) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "ports.issueBase plus ports.modulo exceeds the TCP port range",
    );
  }
  if (ports.prBase + ports.modulo - 1 > 65535) {
    throw new FactoryError(
      "CONFIG_INVALID",
      "ports.prBase plus ports.modulo exceeds the TCP port range",
    );
  }
  const issueStart = ports.issueBase;
  const issueEnd = ports.issueBase + ports.modulo - 1;
  const prStart = ports.prBase;
  const prEnd = ports.prBase + ports.modulo - 1;
  if (issueStart <= prEnd && prStart <= issueEnd) {
    throw new FactoryError("CONFIG_INVALID", "ports issue and PR ranges must not overlap");
  }
  if (ports.primary >= issueStart && ports.primary <= issueEnd) {
    throw new FactoryError("CONFIG_INVALID", "ports.primary must not overlap the issue port range");
  }
  if (ports.primary >= prStart && ports.primary <= prEnd) {
    throw new FactoryError("CONFIG_INVALID", "ports.primary must not overlap the PR port range");
  }
  return ports;
}

const ALLOWED_TOP_LEVEL = new Set([
  "$schema",
  "schemaVersion",
  "runtimeCompatibility",
  "installMode",
  "agents",
  "provider",
  "layout",
  "ports",
  "baseBranch",
  "verifyCommand",
  "verify",
  "pathScopes",
  "verificationGuidance",
  "projectDocs",
  "worktree",
  "risk",
  "maintenance",
  "review",
  "maxRepairCycles",
  "security",
  "isolation",
  "options",
]);

function sectionObject(input: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = input[field];
  if (value !== undefined && !isRecord(value))
    throw new FactoryError("CONFIG_INVALID", `${field} must be an object`);
  return isRecord(value) ? value : {};
}

export function validateConfig(input: unknown): FactoryConfig {
  if (!isRecord(input))
    throw new FactoryError("CONFIG_INVALID", "factory config must be a JSON object");
  if (input.schemaVersion === undefined) {
    throw new FactoryError(
      "CONFIG_SCHEMA_VERSION_UNSUPPORTED",
      `factory config is missing schemaVersion; this package requires exactly schemaVersion: ${FACTORY_CONFIG_SCHEMA_VERSION}. Add "schemaVersion": ${FACTORY_CONFIG_SCHEMA_VERSION} after comparing the config with the current reference documentation.`,
    );
  }
  if (input.schemaVersion !== FACTORY_CONFIG_SCHEMA_VERSION) {
    throw new FactoryError(
      "CONFIG_SCHEMA_VERSION_UNSUPPORTED",
      `unsupported factory config schemaVersion ${JSON.stringify(input.schemaVersion)}; this package requires exactly schemaVersion: ${FACTORY_CONFIG_SCHEMA_VERSION}. Compare the config with the current reference documentation, update it manually, and set "schemaVersion": ${FACTORY_CONFIG_SCHEMA_VERSION}.`,
    );
  }
  const runtimeCompatibility = validateRuntimeCompatibility(
    sectionObject(input, "runtimeCompatibility"),
  );
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL.has(key))
      throw new FactoryError("CONFIG_INVALID", `unknown config field: ${key}`);
  }
  if (input.$schema !== undefined && typeof input.$schema !== "string") {
    throw new FactoryError("CONFIG_INVALID", "$schema must be a string");
  }

  const agentsInput = sectionObject(input, "agents");
  const providerInput = sectionObject(input, "provider");
  const layoutInput = sectionObject(input, "layout");
  const portsInput = sectionObject(input, "ports");
  const worktreeInput = sectionObject(input, "worktree");
  const riskInput = sectionObject(input, "risk");
  const maintenanceInput = sectionObject(input, "maintenance");
  const reviewInput = sectionObject(input, "review");
  const securityInput = sectionObject(input, "security");
  const isolationInput = sectionObject(input, "isolation");
  const verifyInput = sectionObject(input, "verify");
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
    throw new FactoryError("CONFIG_INVALID", "maintenance.notesPath must be a string");
  }
  if (typeof notesPath === "string") validateRelativePath(notesPath, "maintenance.notesPath");

  if (reviewInput.required !== undefined && typeof reviewInput.required !== "boolean") {
    throw new FactoryError("CONFIG_INVALID", "review.required must be a boolean");
  }

  const riskLabel = optionalString(riskInput.label, "risk.label", DEFAULT_CONFIG.risk.label);
  if (!riskLabel.trim()) throw new FactoryError("CONFIG_INVALID", "risk.label must not be empty");
  validatePromptString(riskLabel, "risk.label");
  if (
    FACTORY_LIFECYCLE_LABELS.some((label) => label.toLowerCase() === riskLabel.trim().toLowerCase())
  ) {
    throw new FactoryError("CONFIG_INVALID", "risk.label must not reuse a factory lifecycle label");
  }
  const reviewSkill = optionalString(
    reviewInput.skill,
    "review.skill",
    DEFAULT_CONFIG.review.skill,
  );
  if (!reviewSkill.trim())
    throw new FactoryError("CONFIG_INVALID", "review.skill must not be empty");
  validatePromptString(reviewSkill, "review.skill");

  const verifyCommand = optionalString(input.verifyCommand, "verifyCommand", "");
  validatePromptString(verifyCommand, "verifyCommand");
  const verificationGuidance = readStringArray(input.verificationGuidance, "verificationGuidance");
  validatePromptStrings(verificationGuidance, "verificationGuidance");
  const riskPaths = readStringArray(riskInput.paths, "risk.paths");
  validatePromptStrings(riskPaths, "risk.paths");
  const trustedPrAuthors = readStringArray(
    worktreeInput.trustedPrAuthors,
    "worktree.trustedPrAuthors",
  );
  validatePromptStrings(trustedPrAuthors, "worktree.trustedPrAuthors");

  const isolation = validateIsolation(isolationInput);
  return {
    schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION,
    installMode: validateEnum(
      input.installMode,
      ["linked", "vendored"] as const,
      "installMode",
      DEFAULT_CONFIG.installMode,
    ),
    agents: validateAgents(agentsInput),
    provider: validateProvider(providerInput),
    layout: validateLayout(layoutInput),
    ports: validatePorts(portsInput),
    baseBranch: validateBaseBranch(input),
    verifyCommand,
    verify: validateVerify(verifyInput, isolation),
    pathScopes: validatePathScopes(input),
    verificationGuidance,
    projectDocs: validateProjectDocs(input),
    runtimeCompatibility,
    worktree: {
      copyFiles: validateCopyFiles(worktreeInput),
      setupCommands: validateSetupCommands(worktreeInput),
      prCheckout: validatePrCheckout(worktreeInput),
      prSetup: validatePrSetup(worktreeInput),
      trustedPrAuthors,
    },
    risk: {
      label: riskLabel,
      paths: riskPaths,
    },
    maintenance: {
      ...(typeof notesPath === "string" ? { notesPath } : {}),
    },
    review: {
      required: reviewInput.required === undefined ? true : reviewInput.required,
      skill: reviewSkill,
    },
    maxRepairCycles: validateMaxRepairCycles(input),
    security: validateSecurity(securityInput),
    isolation,
    options: validateOptions(sectionObject(input, "options")),
  };
}

export function configPathFor(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "config.json");
}

export function localConfigPathFor(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "config.local.json");
}

function assertNoSymlinkedLocalConfigPath(projectRoot: string, localPath: string): void {
  const relative = path.relative(projectRoot, localPath);
  let current = projectRoot;
  for (const part of relative.split(/[\\/]+/).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `Invalid ${localPath}: local config path contains a symlink at ${current}`,
      );
    }
  }
}

function parseJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `Failed to parse ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function validationError(error: unknown, filePath: string): FactoryError {
  const errorCode = factoryErrorCode(error);
  const code =
    errorCode === "CONFIG_SCHEMA_VERSION_UNSUPPORTED" ||
    errorCode === "CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED"
      ? errorCode
      : "CONFIG_INVALID";
  return new FactoryError(
    code,
    `Invalid ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error instanceof Error ? error : undefined },
  );
}

function collectLeafKeys(value: unknown, prefix = ""): string[] {
  if (!isRecord(value)) return prefix ? [prefix] : [];
  const keys: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === "$schema") continue;
    const childPath = prefix ? `${prefix}.${key}` : key;
    if (isRecord(child)) keys.push(...collectLeafKeys(child, childPath));
    else keys.push(childPath);
  }
  return keys;
}

function validateLocalLayout(input: Record<string, unknown>): Partial<LayoutConfig> {
  assertAllowedKeys(input, ["worktreeParent", "issueName", "prName"], "layout");
  const result: Partial<LayoutConfig> = {};
  if (input.worktreeParent !== undefined) {
    if (typeof input.worktreeParent !== "string") {
      throw new FactoryError("CONFIG_INVALID", "layout.worktreeParent must be a string");
    }
    validateWorktreeParent(input.worktreeParent);
    result.worktreeParent = input.worktreeParent;
  }
  if (input.issueName !== undefined) {
    if (typeof input.issueName !== "string") {
      throw new FactoryError("CONFIG_INVALID", "layout.issueName must be a string");
    }
    result.issueName = validateNameTemplate(input.issueName, "layout.issueName");
  }
  if (input.prName !== undefined) {
    if (typeof input.prName !== "string") {
      throw new FactoryError("CONFIG_INVALID", "layout.prName must be a string");
    }
    result.prName = validateNameTemplate(input.prName, "layout.prName");
  }
  return result;
}

function validateLocalPorts(input: Record<string, unknown>): Partial<PortsConfig> {
  assertAllowedKeys(input, ["primary", "issueBase", "prBase", "modulo"], "ports");
  const result: Partial<PortsConfig> = {};
  if (input.primary !== undefined) result.primary = validatePort(input.primary, "ports.primary");
  if (input.issueBase !== undefined)
    result.issueBase = validatePort(input.issueBase, "ports.issueBase");
  if (input.prBase !== undefined) result.prBase = validatePort(input.prBase, "ports.prBase");
  if (input.modulo !== undefined) {
    result.modulo = validatePort(input.modulo, "ports.modulo");
    if (result.modulo > 1000) {
      throw new FactoryError("CONFIG_INVALID", "ports.modulo must be at most 1000");
    }
  }
  return result;
}

export function validateLocalConfigOverride(input: unknown): LocalConfigOverride {
  if (!isRecord(input)) {
    throw new FactoryError("CONFIG_INVALID", "factory local config must be a JSON object");
  }
  if (input.schemaVersion !== FACTORY_CONFIG_SCHEMA_VERSION) {
    throw new FactoryError(
      "CONFIG_SCHEMA_VERSION_UNSUPPORTED",
      `unsupported factory local config schemaVersion ${JSON.stringify(input.schemaVersion)}; this package requires exactly schemaVersion: ${FACTORY_CONFIG_SCHEMA_VERSION}`,
    );
  }
  assertAllowedKeys(
    input,
    ["$schema", "schemaVersion", "layout", "ports", "provider", "isolation"],
    "local config",
  );
  if (input.$schema !== undefined && typeof input.$schema !== "string") {
    throw new FactoryError("CONFIG_INVALID", "$schema must be a string");
  }
  const result: LocalConfigOverride = { schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION };
  if (input.layout !== undefined) {
    if (!isRecord(input.layout))
      throw new FactoryError("CONFIG_INVALID", "layout must be an object");
    result.layout = validateLocalLayout(input.layout);
  }
  if (input.ports !== undefined) {
    if (!isRecord(input.ports)) throw new FactoryError("CONFIG_INVALID", "ports must be an object");
    result.ports = validateLocalPorts(input.ports);
  }
  if (input.provider !== undefined) {
    if (!isRecord(input.provider))
      throw new FactoryError("CONFIG_INVALID", "provider must be an object");
    assertAllowedKeys(input.provider, ["fetch"], "provider");
    if (input.provider.fetch !== undefined && typeof input.provider.fetch !== "boolean") {
      throw new FactoryError("CONFIG_INVALID", "provider.fetch must be a boolean");
    }
    result.provider = {
      ...(typeof input.provider.fetch === "boolean" ? { fetch: input.provider.fetch } : {}),
    };
  }
  if (input.isolation !== undefined) {
    if (!isRecord(input.isolation)) {
      throw new FactoryError("CONFIG_INVALID", "isolation must be an object");
    }
    assertAllowedKeys(input.isolation, ["provider"], "isolation");
    if (input.isolation.provider !== undefined) {
      const provider = input.isolation.provider;
      if (typeof provider !== "string" || !["docker", "podman", "custom"].includes(provider)) {
        throw new FactoryError(
          "CONFIG_INVALID",
          'isolation.provider in local config must be "docker", "podman", or "custom"; local overrides cannot disable isolation',
        );
      }
      result.isolation = { provider: provider as "docker" | "podman" | "custom" };
    } else {
      result.isolation = {};
    }
  }
  return result;
}

function mergeLocalConfig(base: FactoryConfig, local: LocalConfigOverride): FactoryConfig {
  const merged = structuredClone(base);
  if (local.layout) Object.assign(merged.layout, local.layout);
  if (local.ports) Object.assign(merged.ports, local.ports);
  if (local.provider?.fetch !== undefined) merged.provider.fetch = local.provider.fetch;
  if (local.isolation?.provider !== undefined) {
    const provider = local.isolation.provider;
    if (base.isolation.provider === "none") {
      throw new FactoryError(
        "CONFIG_INVALID",
        "local config cannot change isolation.provider when the committed repository configuration disables isolation",
      );
    }
    if ((provider === "docker" || provider === "podman") && !base.isolation.image) {
      throw new FactoryError(
        "CONFIG_INVALID",
        `local config cannot select ${provider} because the committed repository configuration does not provide isolation.image`,
      );
    }
    if (
      provider === "custom" &&
      (!base.isolation.customRunner.executable ||
        !base.isolation.customRunner.args.some((arg) => arg.includes("{worktree}")) ||
        !base.isolation.customRunner.args.some((arg) => arg.includes("{command}")))
    ) {
      throw new FactoryError(
        "CONFIG_INVALID",
        "local config cannot select custom isolation because the committed repository configuration does not provide a valid isolation.customRunner",
      );
    }
    merged.isolation.provider = provider;
  }
  try {
    return validateConfig(merged);
  } catch (error) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `combined committed and local factory configuration is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error instanceof Error ? error : undefined },
    );
  }
}

export function loadBaseConfig(projectRoot: string): FactoryConfig {
  const configPath = configPathFor(projectRoot);
  if (!existsSync(configPath)) return structuredClone(DEFAULT_CONFIG);
  const parsed = parseJsonFile(configPath);
  try {
    return validateConfig(parsed);
  } catch (error) {
    throw validationError(error, configPath);
  }
}

export function loadConfigWithProvenance(projectRoot: string): ConfigResolution {
  const configPath = configPathFor(projectRoot);
  const hasBase = existsSync(configPath);
  const parsedBase = hasBase
    ? parseJsonFile(configPath)
    : { schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION };
  let base: FactoryConfig;
  try {
    base = validateConfig(parsedBase);
  } catch (error) {
    throw validationError(error, configPath);
  }
  const resolution: ConfigResolution = {
    config: base,
    configPath,
    localOverrides: [],
    explicitKeys: hasBase && isRecord(parsedBase) ? collectLeafKeys(parsedBase) : [],
  };
  const localPath = localConfigPathFor(projectRoot);
  if (!existsSync(localPath)) return resolution;
  assertNoSymlinkedLocalConfigPath(projectRoot, localPath);
  const parsedLocal = parseJsonFile(localPath);
  let local: LocalConfigOverride;
  try {
    local = validateLocalConfigOverride(parsedLocal);
  } catch (error) {
    throw validationError(error, localPath);
  }
  try {
    resolution.config = mergeLocalConfig(base, local);
  } catch (error) {
    throw validationError(error, localPath);
  }
  resolution.localConfigPath = localPath;
  resolution.localOverrides = collectLeafKeys(parsedLocal).filter(
    (key) => key !== "schemaVersion" && key !== "$schema",
  );
  return resolution;
}

export function loadConfig(projectRoot: string): FactoryConfig {
  return loadConfigWithProvenance(projectRoot).config;
}
