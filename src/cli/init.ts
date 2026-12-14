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
    if (parsed.scripts?.test) return "npm test";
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
  return {
    async ask(question, defaultValue) {
      const suffix = defaultValue ? ` (${defaultValue})` : "";
      const answer = await rl.question(`${question}${suffix}: `);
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

export async function initProject(
  options: InitOptions,
): Promise<{ configPath: string; syncChanged: string[]; conflicts: string[] }> {
  const cwd = path.resolve(options.cwd);
  if (!isGitRepository(cwd)) throw new Error(`not inside a git repository: ${cwd}`);

  const baseBranch = detectBaseBranch(cwd);
  let verifyCommand = options.verifyCommand ?? detectVerifyCommand(cwd);
  let installGitHooks = options.installGitHooks === true;
  let templates = options.templates === true;

  if (!options.yes) {
    const prompter = createPrompter();
    try {
      verifyCommand = await prompter.ask("Verification command", verifyCommand || "npm run verify");
      if (!options.installGitHooks && !options.noInstallGitHooks) {
        installGitHooks = await prompter.askYesNo(
          "Install optional .githooks/pre-push and set core.hooksPath?",
          false,
        );
      }
      if (!options.templates && !options.noTemplates) {
        templates = await prompter.askYesNo("Install generic GitHub issue/PR templates?", false);
      }
    } finally {
      prompter.close();
    }
  }

  const copyFiles = existsSync(path.join(cwd, ".env.example"))
    ? [{ from: ".env.example", to: ".env.local", ifMissing: true }]
    : [];
  const setupCommands = existsSync(path.join(cwd, "package-lock.json"))
    ? [{ command: "npm ci", ifFileExists: "package-lock.json", ifMissing: "node_modules" }]
    : [];

  const config: FactoryConfig = validateConfig({
    schemaVersion: 1,
    baseBranch,
    verifyCommand,
    projectDocs: ["AGENTS.md"],
    worktree: {
      copyFiles,
      setupCommands,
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
  const preflight = syncProject(cwd, { ...sharedSyncOptions, dryRun: true });
  if (preflight.conflicts.length > 0) {
    return { configPath, syncChanged: preflight.changed, conflicts: preflight.conflicts };
  }

  if (!options.dryRun) {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  }

  const syncResult = options.dryRun ? preflight : syncProject(cwd, sharedSyncOptions);

  if (installGitHooks && !options.dryRun && syncResult.conflicts.length === 0) {
    runCommand("git", ["config", "core.hooksPath", ".githooks"], cwd);
  }

  return { configPath, syncChanged: syncResult.changed, conflicts: syncResult.conflicts };
}
