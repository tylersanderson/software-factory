import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { FactoryError } from "../core/errors.js";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  DEFAULT_CONFIG,
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_VERSION,
  configPathFor,
  validateConfig,
  type FactoryConfig,
  type InstallMode,
} from "../core/config.js";
import { hasFactoryDependency, inferCliPrefix } from "../core/cli-invocation.js";
import { findInstalledFactoryPackage, linkedSchemaRefFor } from "./schema-resolution.js";
import { getCurrentBranch, isGitRepository, runCommand, runGit } from "../core/git.js";
import { githubRepoTarget } from "../core/github.js";
import { gh } from "../core/github-cli.js";
import { withFactoryLock } from "../core/lock.js";
import { syncProjectWithInternalOptions } from "../sync/sync-project.js";
import {
  assertNoInterruptedOperation,
  clearOperationJournal,
  writeOperationJournal,
} from "../sync/journal.js";
import { writeFileAtomic } from "../sync/write-files.js";
import { backupProjectFile } from "../sync/backup.js";
import { createLabels } from "./labels.js";

export interface InitOptions {
  cwd: string;
  yes?: boolean;
  dryRun?: boolean;
  force?: boolean;
  verifyCommand?: string;
  skipPackageScripts?: boolean;
  installGitHooks?: boolean;
  noInstallGitHooks?: boolean;
  templates?: boolean;
  noTemplates?: boolean;
  copyConfig?: boolean;
  setupCommands?: boolean;
  noCopyConfig?: boolean;
  noSetupCommands?: boolean;
  agents?: string;
  agentHooks?: boolean;
  noAgentHooks?: boolean;
  agentSkills?: boolean;
  noAgentSkills?: boolean;
  agentInstructions?: boolean;
  noAgentInstructions?: boolean;
  remote?: string;
  noFetch?: boolean;
  advanced?: boolean;
  installMode?: string;
}

function detectBaseBranch(cwd: string, remote: string): string {
  const head = runGit(cwd, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], {
    allowFailure: true,
  }).stdout.trim();
  if (head.startsWith(`${remote}/`)) return head.slice(remote.length + 1);
  if (
    runGit(cwd, ["show-ref", "--verify", "--quiet", "refs/heads/main"], { allowFailure: true }).ok
  )
    return "main";
  if (
    runGit(cwd, ["show-ref", "--verify", "--quiet", "refs/heads/master"], { allowFailure: true }).ok
  )
    return "master";
  return getCurrentBranch(cwd) || DEFAULT_CONFIG.baseBranch;
}

function verifyRunnerForPackageManager(packageManager: string): string {
  if (packageManager === "yarn") return "yarn";
  if (packageManager === "bun") return "bun run";
  if (packageManager === "pnpm") return "pnpm run";
  return "npm run";
}

export interface VerifyDetectionOptions {
  platform?: NodeJS.Platform;
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function detectVerifyCommand(
  cwd: string,
  packageManager: PackageManagerSetup | null,
  options: VerifyDetectionOptions = {},
): string {
  const packagePath = path.join(cwd, "package.json");
  if (existsSync(packagePath)) {
    try {
      const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
        packageManager?: unknown;
        scripts?: Record<string, string>;
      };
      const declared =
        typeof parsed.packageManager === "string"
          ? (parsed.packageManager.match(/^([a-z]+)@/)?.[1] ?? "")
          : "";
      const runner = verifyRunnerForPackageManager(declared || packageManager?.executable || "npm");
      for (const script of ["verify", "check", "ci"]) {
        if (parsed.scripts?.[script]) return `${runner} ${script}`;
      }
    } catch {
      // Fall through to non-Node detection below.
    }
  }
  const has = (file: string) => existsSync(path.join(cwd, file));
  try {
    if (has("Makefile")) {
      const content = readFileSync(path.join(cwd, "Makefile"), "utf8");
      if (/^verify\s*:/m.test(content)) return "make verify";
      if (/^check\s*:/m.test(content)) return "make check";
    }
  } catch {
    // Ignore unreadable Makefile.
  }
  try {
    if (has("Justfile")) {
      const content = readFileSync(path.join(cwd, "Justfile"), "utf8");
      if (/^verify\s*:/m.test(content)) return "just verify";
      if (/^check\s*:/m.test(content)) return "just check";
    }
  } catch {
    // Ignore unreadable Justfile.
  }
  // Direct `./scripts/verify` commands run through the platform shell: an
  // execute bit on POSIX, and never extensionless or `.sh` scripts on Windows
  // where cmd.exe cannot invoke them. Unusable candidates are left undetected
  // so the operator configures an explicit command instead.
  if ((options.platform ?? process.platform) !== "win32") {
    for (const candidate of ["scripts/verify", "scripts/verify.sh"]) {
      if (has(candidate) && isExecutableFile(path.join(cwd, candidate))) {
        return `./${candidate}`;
      }
    }
  }
  return "";
}

/**
 * Lower-confidence verification suggestions shown to an interactive operator.
 * Unlike detectVerifyCommand these are not blindly selected by --yes because
 * test/lint/build subsets often do not form a complete merge gate by themselves.
 */
export function detectVerifyCandidates(
  cwd: string,
  packageManager: PackageManagerSetup | null,
): string[] {
  const candidates: string[] = [];
  const add = (command: string): void => {
    if (command && !candidates.includes(command)) candidates.push(command);
  };
  const packagePath = path.join(cwd, "package.json");
  if (existsSync(packagePath)) {
    try {
      const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
        packageManager?: unknown;
        scripts?: Record<string, string>;
      };
      const declared =
        typeof parsed.packageManager === "string"
          ? (parsed.packageManager.match(/^([a-z]+)@/)?.[1] ?? "")
          : "";
      const runner = verifyRunnerForPackageManager(declared || packageManager?.executable || "npm");
      for (const script of ["test", "lint", "typecheck", "build"]) {
        if (parsed.scripts?.[script]) add(`${runner} ${script}`);
      }
    } catch {
      // Non-Node suggestions below still apply.
    }
  }
  const has = (file: string) => existsSync(path.join(cwd, file));
  if (has("pyproject.toml") || has("pytest.ini")) add("pytest");
  if (has("Cargo.toml")) add("cargo test");
  if (has("go.mod")) add("go test ./...");
  if (has("gradlew")) add("./gradlew check");
  if (has("pom.xml")) add("mvn test");
  const detected = detectVerifyCommand(cwd, packageManager);
  return candidates.filter((candidate) => candidate !== detected);
}

const HOST_DIRECTORY_BY_TARGET: [FactoryConfig["agents"]["targets"][number], string][] = [
  ["devin", ".devin"],
  ["claude", ".claude"],
  ["codex", ".codex"],
  ["cursor", ".cursor"],
  ["windsurf", ".windsurf"],
  ["gemini", ".gemini"],
];

export function detectAgentTargets(cwd: string): FactoryConfig["agents"]["targets"] | undefined {
  const detected = HOST_DIRECTORY_BY_TARGET.filter(([, directory]) =>
    existsSync(path.join(cwd, directory)),
  ).map(([target]) => target);
  return detected.length > 0 ? detected : undefined;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) =>
        deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
      )
    );
  }
  return false;
}

function diffDefaults(value: unknown, defaults: unknown): unknown {
  if (Array.isArray(value) || typeof value !== "object" || value === null) {
    return deepEqual(value, defaults) ? undefined : value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const diff = diffDefaults(item, (defaults as Record<string, unknown> | undefined)?.[key]);
    if (diff !== undefined) result[key] = diff;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Project `.factory/config.json` down to the fields that differ from factory
 * defaults so newly initialized repositories commit a small, readable config
 * instead of a full serialization of every default.
 */
export function schemaRefForMode(installMode: InstallMode, cwd?: string): string {
  if (installMode !== "linked") return FACTORY_CONFIG_SCHEMA_REF;
  // When the package is already installed, compute the reference that matches
  // real resolution (including hoisted monorepo layouts); otherwise fall back
  // to the conventional project-root reference.
  return cwd === undefined ? FACTORY_CONFIG_LINKED_SCHEMA_REF : linkedSchemaRefFor(cwd);
}

export function minimalConfigJson(config: FactoryConfig, cwd?: string): Record<string, unknown> {
  const projected = (diffDefaults(config, DEFAULT_CONFIG) ?? {}) as Record<string, unknown>;
  delete projected.schemaVersion;
  return {
    $schema: schemaRefForMode(config.installMode, cwd),
    schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION,
    ...projected,
    verifyCommand: config.verifyCommand,
  };
}

interface PackageManagerSetup {
  executable: string;
  args: string[];
  lockfile: string;
  description: string;
}

function detectPackageManagerSetup(cwd: string): PackageManagerSetup | null {
  const packageJsonPath = path.join(cwd, "package.json");
  let packageManagerField = "";
  if (existsSync(packageJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
        packageManager?: unknown;
      };
      if (typeof parsed.packageManager === "string") packageManagerField = parsed.packageManager;
    } catch {
      // Lockfiles below are still useful evidence.
    }
  }
  const has = (file: string) => existsSync(path.join(cwd, file));
  const preferred = packageManagerField.match(/^([a-z]+)@/)?.[1] ?? "";

  if (preferred === "pnpm" && !has("pnpm-lock.yaml")) return null;
  if (has("pnpm-lock.yaml")) {
    return {
      executable: "pnpm",
      args: ["install", "--frozen-lockfile"],
      lockfile: "pnpm-lock.yaml",
      description: "pnpm install --frozen-lockfile",
    };
  }
  if (preferred === "yarn" && !has("yarn.lock")) return null;
  if (preferred !== "pnpm" && has("yarn.lock")) {
    const major = Number(packageManagerField.match(/^yarn@(\d+)/)?.[1] ?? "1");
    const immutable = Number.isInteger(major) && major >= 2 ? "--immutable" : "--frozen-lockfile";
    return {
      executable: "yarn",
      args: ["install", immutable],
      lockfile: "yarn.lock",
      description: `yarn install ${immutable}`,
    };
  }
  if (preferred === "bun" && !has("bun.lock") && !has("bun.lockb")) return null;
  if (preferred !== "pnpm" && preferred !== "yarn" && (has("bun.lock") || has("bun.lockb"))) {
    return {
      executable: "bun",
      args: ["install", "--frozen-lockfile"],
      lockfile: has("bun.lock") ? "bun.lock" : "bun.lockb",
      description: "bun install --frozen-lockfile",
    };
  }
  if (preferred && preferred !== "npm") return null;
  if (has("package-lock.json")) {
    return {
      executable: "npm",
      args: ["ci"],
      lockfile: "package-lock.json",
      description: "npm ci",
    };
  }
  return null;
}

interface Prompter {
  ask(question: string, defaultValue: string): Promise<string>;
  askYesNo(question: string, defaultValue: boolean): Promise<boolean>;
  close(): void;
}

function createPrompter(): Prompter {
  const rl = readline.createInterface({ input, output });
  const bufferedLines: string[] = [];
  const waiters: {
    resolve: (line: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  let closed = false;
  const eofError = (): FactoryError =>
    new FactoryError(
      "CLI_USAGE",
      "interactive input ended before init completed; rerun in a terminal or pass --yes with explicit init flags",
    );
  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(line);
    else bufferedLines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const waiter of waiters.splice(0)) waiter.reject(eofError());
  });
  const nextLine = (): Promise<string> => {
    const buffered = bufferedLines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    if (closed) return Promise.reject(eofError());
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  };
  return {
    async ask(question, defaultValue) {
      const suffix = defaultValue ? ` (${defaultValue})` : "";
      output.write(`${question}${suffix}: `);
      const answer = await nextLine();
      return answer.trim() || defaultValue;
    },
    async askYesNo(question, defaultValue) {
      const answer = await this.ask(`${question} [y/n]`, defaultValue ? "y" : "n");
      return answer.toLowerCase().startsWith("y");
    },
    close() {
      rl.close();
    },
  };
}

export interface InitResult {
  configPath: string;
  syncChanged: string[];
  actions: string[];
  conflicts: string[];
  config: FactoryConfig;
  dryRun: boolean;
  backupPath?: string;
}

function parseAgentTargets(
  value: string | undefined,
): FactoryConfig["agents"]["targets"] | undefined {
  if (value === undefined) return undefined;
  const rawParts = value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (rawParts.includes("none") && rawParts.length > 1) {
    throw new FactoryError(
      "CLI_USAGE",
      "agents target 'none' cannot be combined with other targets",
    );
  }
  const targets: FactoryConfig["agents"]["targets"] = [];
  for (const target of rawParts) {
    if (target === "none") continue;
    if (!["devin", "claude", "codex", "cursor", "windsurf", "gemini", "manual"].includes(target)) {
      throw new FactoryError(
        "CLI_USAGE",
        `unsupported agent target '${target}'; expected comma-separated values from devin,claude,codex,cursor,windsurf,gemini,manual or 'none'`,
      );
    }
    if (!targets.includes(target as FactoryConfig["agents"]["targets"][number])) {
      targets.push(target as FactoryConfig["agents"]["targets"][number]);
    }
  }
  return targets;
}

export function parseInstallMode(value: string): InstallMode {
  if (value === "linked" || value === "vendored") return value;
  throw new FactoryError(
    "CLI_USAGE",
    `unsupported install mode '${value}'; expected 'linked' or 'vendored'`,
  );
}

/**
 * Linked installations resolve the hook runtime, skill prompts, schema, and
 * context from the installed sfactory package, so they only make sense when
 * the package is a local dependency of a Node project. Everything else
 * (non-Node repositories, global or npx-only usage) defaults to the
 * self-contained vendored layout.
 */
export function detectInstallMode(cwd: string): InstallMode {
  const packagePath = path.join(cwd, "package.json");
  if (!existsSync(packagePath)) return "vendored";
  try {
    const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as Parameters<
      typeof hasFactoryDependency
    >[0];
    return hasFactoryDependency(parsed) || findInstalledFactoryPackage(cwd) !== null
      ? "linked"
      : "vendored";
  } catch {
    return findInstalledFactoryPackage(cwd) !== null ? "linked" : "vendored";
  }
}

function detectContainerProvider(cwd: string): "docker" | "podman" | undefined {
  for (const provider of ["docker", "podman"] as const) {
    const result = runCommand(provider, ["--version"], cwd, {
      allowFailure: true,
      timeoutMs: 5000,
    });
    if (result.ok) return provider;
  }
  return undefined;
}

export async function initProject(options: InitOptions): Promise<InitResult> {
  const cwd = path.resolve(options.cwd);
  if (!isGitRepository(cwd))
    throw new FactoryError("GIT_OPERATION_FAILED", `not inside a git repository: ${cwd}`);

  const remote = options.remote ?? DEFAULT_CONFIG.provider.remote;
  let baseBranch = detectBaseBranch(cwd, remote);
  const packageManagerSetup = detectPackageManagerSetup(cwd);
  let verifyCommand = options.verifyCommand ?? detectVerifyCommand(cwd, packageManagerSetup);
  let installGitHooks = options.installGitHooks === true;
  let templates = options.templates === true;
  const envTemplateDetected = existsSync(path.join(cwd, ".env.example"));
  if (options.copyConfig && options.noCopyConfig) {
    throw new FactoryError("CLI_USAGE", "conflicting init options: copyConfig and noCopyConfig");
  }
  if (options.setupCommands && options.noSetupCommands) {
    throw new FactoryError(
      "CLI_USAGE",
      "conflicting init options: setupCommands and noSetupCommands",
    );
  }
  let includeCopyConfig = envTemplateDetected && options.copyConfig === true;
  let includeSetupCommands = packageManagerSetup !== null && options.setupCommands === true;
  let agentTargets =
    parseAgentTargets(options.agents) ?? detectAgentTargets(cwd) ?? DEFAULT_CONFIG.agents.targets;
  const detectedInstallMode = detectInstallMode(cwd);
  let installMode: InstallMode =
    options.installMode !== undefined ? parseInstallMode(options.installMode) : detectedInstallMode;
  const detectedContainerProvider =
    options.yes !== true && options.advanced === true ? detectContainerProvider(cwd) : undefined;
  let isolationProvider: FactoryConfig["isolation"]["provider"] = "none";
  let isolationImage = "";
  let prCheckout: FactoryConfig["worktree"]["prCheckout"] = "trusted-authors";
  let readyApprovers: string[] = [];
  if (options.agentHooks && options.noAgentHooks) {
    throw new FactoryError("CLI_USAGE", "conflicting init options: agentHooks and noAgentHooks");
  }
  if (options.agentSkills && options.noAgentSkills) {
    throw new FactoryError("CLI_USAGE", "conflicting init options: agentSkills and noAgentSkills");
  }
  if (options.agentInstructions && options.noAgentInstructions) {
    throw new FactoryError(
      "CLI_USAGE",
      "conflicting init options: agentInstructions and noAgentInstructions",
    );
  }

  if (!options.yes) {
    const prompter = createPrompter();
    try {
      const installModeReason =
        installMode === "linked"
          ? detectedInstallMode === "linked"
            ? "detected an installed sfactory package; runtime, prompts, schema, and context update with package installation"
            : "explicitly selected; runtime, prompts, schema, and context resolve from the installed sfactory package"
          : detectedInstallMode === "linked"
            ? "explicitly selected; self-contained managed files are copied into the repository"
            : "no usable local sfactory package was detected; self-contained managed files are copied into the repository";
      output.write(`Install mode: ${installMode} (${installModeReason})\n`);
      const verifyCandidates = detectVerifyCandidates(cwd, packageManagerSetup);
      if (options.verifyCommand === undefined && verifyCandidates.length > 0) {
        output.write(
          `Detected verification candidates (review before choosing one as the complete gate): ${verifyCandidates.join(", ")}\n`,
        );
      }
      if (options.verifyCommand === undefined) {
        verifyCommand = await prompter.ask(
          "Verification command (examples: npm run verify, make verify, ./scripts/verify)",
          verifyCommand,
        );
      }
      if (options.advanced === true && !options.installGitHooks && !options.noInstallGitHooks) {
        installGitHooks = await prompter.askYesNo(
          "Install optional .githooks/pre-push and set core.hooksPath? This blocks PR worktree creation because checkout-controlled hooks are unsafe",
          false,
        );
      }
      if (!options.templates && !options.noTemplates) {
        templates = await prompter.askYesNo("Install generic GitHub issue/PR templates?", false);
      }
      if (options.agents === undefined) {
        const answer = await prompter.ask(
          "Agent targets comma-separated (devin,claude,codex,cursor,windsurf,gemini,manual; use none for core CLI only)",
          agentTargets.join(","),
        );
        agentTargets = parseAgentTargets(answer) ?? [];
      }
      if (options.advanced === true) {
        baseBranch = await prompter.ask("Base branch", baseBranch);
        if (options.installMode === undefined) {
          const installModeAnswer = await prompter.ask(
            "Install mode (linked resolves runtime/skills/schema from the installed sfactory package and updates on npm install; vendored copies them into the repository for non-Node or self-contained use)",
            installMode,
          );
          installMode = parseInstallMode(installModeAnswer);
        }
        const prCheckoutAnswer = await prompter.ask(
          "PR checkout policy (never, trusted-authors, any-author)",
          prCheckout,
        );
        if (!["never", "trusted-authors", "any-author"].includes(prCheckoutAnswer)) {
          throw new FactoryError(
            "CLI_USAGE",
            `unsupported PR checkout policy '${prCheckoutAnswer}'; expected never, trusted-authors, or any-author`,
          );
        }
        prCheckout = prCheckoutAnswer as FactoryConfig["worktree"]["prCheckout"];
      }
      if (envTemplateDetected && options.copyConfig !== true && options.noCopyConfig !== true) {
        includeCopyConfig = await prompter.askYesNo(
          "Copy .env.example to .env.local in new issue worktrees? Only enable if it is a tracked non-secret template and .env.local is gitignored",
          false,
        );
      }
      if (
        packageManagerSetup &&
        options.setupCommands !== true &&
        options.noSetupCommands !== true
      ) {
        includeSetupCommands = await prompter.askYesNo(
          `Run ${packageManagerSetup.description} in new issue worktrees when ${packageManagerSetup.lockfile} exists and node_modules is missing? Dependency lifecycle scripts can execute code`,
          false,
        );
      }
      if (options.advanced === true) {
        const approverAnswer = await prompter.ask(
          "GitHub logins allowed to approve factory:ready, comma-separated (empty means lifecycle state and digest bindings are strict but approval-author provenance is optional)",
          "",
        );
        readyApprovers = approverAnswer
          .split(/[,\s]+/)
          .map((login) => login.trim())
          .filter(Boolean);
      }
      if (options.advanced === true && detectedContainerProvider) {
        const enableIsolation = await prompter.askYesNo(
          `Configure ${detectedContainerProvider} isolation for dynamic PR verification? PR-controlled install/build/test commands will not run on the host by default`,
          true,
        );
        if (enableIsolation) {
          isolationProvider = detectedContainerProvider;
          while (!isolationImage) {
            isolationImage = await prompter.ask(
              "Trusted container image for isolated PR verification, preferably digest-pinned (required; no default image is chosen for you)",
              "",
            );
            if (!isolationImage)
              output.write("A trusted image reference is required when isolation is enabled.\n");
          }
        }
      }
      output.write(
        `Planned initialization: installMode=${installMode}, baseBranch=${baseBranch}, verifyCommand=${verifyCommand || "(not configured)"}, agentTargets=${agentTargets.join(",") || "none"}, package factory script=${options.skipPackageScripts ? "no" : "yes"}\n`,
      );
    } finally {
      prompter.close();
    }
  }

  const copyFiles = includeCopyConfig
    ? [{ from: ".env.example", to: ".env.local", ifMissing: true }]
    : [];
  const setupCommands =
    includeSetupCommands && packageManagerSetup
      ? [
          {
            executable: packageManagerSetup.executable,
            args: packageManagerSetup.args,
            ifFileExists: packageManagerSetup.lockfile,
            ifMissing: "node_modules",
          },
        ]
      : [];

  const config: FactoryConfig = validateConfig({
    schemaVersion: FACTORY_CONFIG_SCHEMA_VERSION,
    installMode,
    agents: {
      targets: agentTargets,
      hooks: options.noAgentHooks === true ? false : true,
      skills: options.noAgentSkills === true ? false : true,
      instructions: options.noAgentInstructions === true ? false : true,
    },
    provider: { type: "github", remote, fetch: options.noFetch === true ? false : true },
    baseBranch,
    verifyCommand,
    projectDocs:
      agentTargets.length > 0 && options.noAgentInstructions !== true ? ["AGENTS.md"] : [],
    worktree: {
      copyFiles,
      setupCommands,
      prCheckout,
      prSetup: "never",
      trustedPrAuthors: [],
    },
    risk: { label: "risk:high", paths: [] },
    review: { required: true, skill: "factory-review" },
    maxRepairCycles: 3,
    security: {
      lifecycleMode: "strict",
      readyApprovers,
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    },
    isolation: {
      provider: isolationProvider,
      ...(isolationProvider === "docker" || isolationProvider === "podman"
        ? { image: isolationImage }
        : {}),
    },
  });

  const configPath = configPathFor(cwd);
  if (existsSync(configPath) && !options.force) {
    throw new FactoryError(
      "CLI_USAGE",
      `${configPath} already exists; use --force to overwrite it after review`,
    );
  }
  const sharedSyncOptions = {
    config,
    ...(options.force ? { force: true } : {}),
    packageScripts: !options.skipPackageScripts,
    journalOperation: "init" as const,
    journalOperationOptions: {
      packageScripts: !options.skipPackageScripts,
      installGitHook: installGitHooks,
      templates,
      config,
    },
    installGitHook: installGitHooks,
    templates,
  };
  const dryRun = options.dryRun === true;
  const result = withFactoryLock(cwd, "mutation", () => {
    if (!dryRun) assertNoInterruptedOperation(cwd);
    const preflight = syncProjectWithInternalOptions(cwd, { ...sharedSyncOptions, dryRun: true });
    if (preflight.conflicts.length > 0) {
      return {
        configPath,
        syncChanged: preflight.changed,
        actions: preflight.actions,
        conflicts: preflight.conflicts,
        config,
        dryRun,
      };
    }

    let backupPath: string | undefined;
    if (!dryRun) {
      writeOperationJournal(
        cwd,
        "init",
        [`write ${path.relative(cwd, configPath)}`, ...preflight.actions],
        {
          force: options.force === true,
          packageScripts: !options.skipPackageScripts,
          installGitHook: installGitHooks,
          templates,
          config,
        },
      );
      mkdirSync(path.dirname(configPath), { recursive: true });
      backupPath =
        options.force === true
          ? (backupProjectFile(cwd, ".factory/config.json") ?? undefined)
          : undefined;
      writeFileAtomic(configPath, `${JSON.stringify(minimalConfigJson(config, cwd), null, 2)}\n`);
    }

    const syncResult = dryRun ? preflight : syncProjectWithInternalOptions(cwd, sharedSyncOptions);

    if (installGitHooks && !dryRun && syncResult.conflicts.length === 0) {
      runCommand("git", ["config", "core.hooksPath", ".githooks"], cwd);
    }
    if (!dryRun && syncResult.conflicts.length === 0) clearOperationJournal(cwd);

    return {
      configPath,
      syncChanged: syncResult.changed,
      actions: syncResult.actions,
      conflicts: syncResult.conflicts,
      config,
      dryRun,
      ...(backupPath ? { backupPath } : {}),
    };
  });

  if (!options.yes && !dryRun && result.conflicts.length === 0) {
    const ghAvailable = gh(["--version"], cwd, {
      allowFailure: true,
      timeoutMs: 5000,
    }).ok;
    if (ghAvailable && githubRepoTarget(cwd, remote)) {
      const labelPrompter = createPrompter();
      try {
        const createNow = await labelPrompter.askYesNo(
          "Create the factory label set on GitHub now?",
          false,
        );
        if (createNow) {
          try {
            for (const action of createLabels(cwd, false)) output.write(`${action}\n`);
          } catch (error) {
            output.write(
              `Label creation did not complete: ${error instanceof Error ? error.message : String(error)}. Run '${inferCliPrefix(cwd)} labels create' after checking gh authentication.\n`,
            );
          }
        }
      } catch {
        // EOF or a non-interactive input stream simply skips the optional handoff.
      } finally {
        labelPrompter.close();
      }
    }
  }
  return result;
}
