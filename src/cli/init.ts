import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  DEFAULT_CONFIG,
  configPathFor,
  validateConfig,
  type FactoryConfig,
} from "../core/config.js";
import { getCurrentBranch, isGitRepository, runCommand, runGit } from "../core/git.js";
import { syncProject } from "../sync/sync-project.js";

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
}

function detectBaseBranch(cwd: string): string {
  const head = runGit(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
    allowFailure: true,
  }).stdout.trim();
  if (head.startsWith("origin/")) return head.slice("origin/".length);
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

function detectVerifyCommand(cwd: string): string {
  const packagePath = path.join(cwd, "package.json");
  if (!existsSync(packagePath)) return "";
  try {
    const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    if (parsed.scripts?.verify) return "npm run verify";
  } catch {
    return "";
  }
  return "";
}

interface Prompter {
  ask(question: string, defaultValue: string): Promise<string>;
  askYesNo(question: string, defaultValue: boolean): Promise<boolean>;
  close(): void;
}

function createPrompter(): Prompter {
  const rl = readline.createInterface({ input, output });
  const bufferedLines: string[] = [];
  const waiters: ((line: string) => void)[] = [];
  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else bufferedLines.push(line);
  });
  const nextLine = (): Promise<string> => {
    const buffered = bufferedLines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    return new Promise((resolve) => waiters.push(resolve));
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
  conflicts: string[];
  config: FactoryConfig;
  dryRun: boolean;
}

export async function initProject(options: InitOptions): Promise<InitResult> {
  const cwd = path.resolve(options.cwd);
  if (!isGitRepository(cwd)) throw new Error(`not inside a git repository: ${cwd}`);

  const baseBranch = detectBaseBranch(cwd);
  let verifyCommand = options.verifyCommand ?? detectVerifyCommand(cwd);
  let installGitHooks = options.installGitHooks === true;
  let templates = options.templates === true;
  const envTemplateDetected = existsSync(path.join(cwd, ".env.example"));
  const npmLockDetected = existsSync(path.join(cwd, "package-lock.json"));
  if (options.copyConfig && options.noCopyConfig) {
    throw new Error("conflicting init options: copyConfig and noCopyConfig");
  }
  if (options.setupCommands && options.noSetupCommands) {
    throw new Error("conflicting init options: setupCommands and noSetupCommands");
  }
  let includeCopyConfig = envTemplateDetected && options.copyConfig === true;
  let includeSetupCommands = npmLockDetected && options.setupCommands === true;

  if (!options.yes) {
    const prompter = createPrompter();
    try {
      if (options.verifyCommand === undefined) {
        verifyCommand = await prompter.ask("Verification command", verifyCommand);
      }
      if (!options.installGitHooks && !options.noInstallGitHooks) {
        installGitHooks = await prompter.askYesNo(
          "Install optional .githooks/pre-push and set core.hooksPath?",
          false,
        );
      }
      if (!options.templates && !options.noTemplates) {
        templates = await prompter.askYesNo("Install generic GitHub issue/PR templates?", false);
      }
      if (envTemplateDetected && options.copyConfig !== true && options.noCopyConfig !== true) {
        includeCopyConfig = await prompter.askYesNo(
          "Copy .env.example to .env.local in new issue worktrees? Only enable if it is a tracked non-secret template and .env.local is gitignored",
          false,
        );
      }
      if (npmLockDetected && options.setupCommands !== true && options.noSetupCommands !== true) {
        includeSetupCommands = await prompter.askYesNo(
          "Run npm ci in new issue worktrees when package-lock.json exists and node_modules is missing? Dependency lifecycle scripts can execute code",
          false,
        );
      }
    } finally {
      prompter.close();
    }
  }

  const copyFiles = includeCopyConfig
    ? [{ from: ".env.example", to: ".env.local", ifMissing: true }]
    : [];
  const setupCommands = includeSetupCommands
    ? [
        {
          executable: "npm",
          args: ["ci"],
          ifFileExists: "package-lock.json",
          ifMissing: "node_modules",
        },
      ]
    : [];

  const config: FactoryConfig = validateConfig({
    schemaVersion: 2,
    baseBranch,
    verifyCommand,
    projectDocs: ["AGENTS.md"],
    worktree: {
      copyFiles,
      setupCommands,
      prCheckout: "trusted-authors",
      prSetup: "never",
      trustedPrAuthors: [],
    },
    risk: { label: "risk:high", paths: [] },
    review: { required: true, skill: "factory-review" },
    maxRepairCycles: 3,
  });

  const configPath = configPathFor(cwd);
  if (existsSync(configPath) && !options.force) {
    throw new Error(`${configPath} already exists; use --force to overwrite it after review`);
  }
  const sharedSyncOptions = {
    config,
    ...(options.force ? { force: true } : {}),
    packageScripts: !options.skipPackageScripts,
    installGitHook: installGitHooks,
    templates,
  };
  const dryRun = options.dryRun === true;
  const preflight = syncProject(cwd, { ...sharedSyncOptions, dryRun: true });
  if (preflight.conflicts.length > 0) {
    return {
      configPath,
      syncChanged: preflight.changed,
      conflicts: preflight.conflicts,
      config,
      dryRun,
    };
  }

  if (!dryRun) {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  }

  const syncResult = dryRun ? preflight : syncProject(cwd, sharedSyncOptions);

  if (installGitHooks && !dryRun && syncResult.conflicts.length === 0) {
    runCommand("git", ["config", "core.hooksPath", ".githooks"], cwd);
  }

  return {
    configPath,
    syncChanged: syncResult.changed,
    conflicts: syncResult.conflicts,
    config,
    dryRun,
  };
}
