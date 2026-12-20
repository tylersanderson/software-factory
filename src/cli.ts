#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { initProject, type InitResult } from "./cli/init.js";
import { runDoctor, formatDoctorReport } from "./cli/doctor.js";
import { checkLabels, createLabels, syncLabels } from "./cli/labels.js";
import {
  printWorktreeList,
  printWorktreePrune,
  printWorktreeRepair,
  printWorktreeResult,
  printWorktreeStatus,
} from "./cli/worktree-output.js";
import { configPathFor, loadConfig } from "./core/config.js";
import { FactoryError, factoryErrorCode } from "./core/errors.js";
import { getPrimaryCheckoutRoot, getRepositoryRoot } from "./core/git.js";
import { parsePositiveInteger } from "./core/number.js";
import { JSON_TYPE_PREFIX, packageVersion } from "./core/package-meta.js";
import { resolveFactoryPort } from "./core/ports.js";
import { sanitizeProcessOutput } from "./core/output-safety.js";
import {
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
  listFactoryWorktrees,
  pruneFactoryWorktrees,
  repairWorktree,
  worktreeStatus,
} from "./core/worktree.js";
import { syncProject } from "./sync/sync-project.js";
import { uninstallProject } from "./sync/uninstall.js";
import { recoverProject } from "./sync/recover.js";
import {
  applyPrRiskLabelCli,
  approvePrCli,
  inspectIssueCli,
  inspectPrCli,
  listIssuesCli,
  listPrApprovalsCli,
  markIssueReadyCli,
  revokePrApprovalsCli,
  transitionIssueCli,
  verifyIssueWorktreeCli,
  verifyPrCli,
} from "./cli/security-commands.js";
import { readOperationJournal } from "./sync/journal.js";
import { printContextCommand, printSkillCommand } from "./cli/context-commands.js";
import { probeConfiguredHooks } from "./cli/hook-probes.js";

const COMMAND_HELP: Record<string, string> = {
  init: `sfactory init [--yes] [--dry-run] [--force] [--verify-command <command>]
                        [--skip-package-scripts] [--install-git-hooks|--no-install-git-hooks]
                        [--templates|--no-templates] [--copy-config|--no-copy-config]
                        [--setup-commands|--no-setup-commands] [--agents <targets>]
                        [--agent-hooks|--no-agent-hooks] [--agent-skills|--no-agent-skills]
                        [--agent-instructions|--no-agent-instructions]
                        [--remote <name>] [--no-fetch] [--advanced]
                        [--install-mode <linked|vendored>]

Initialize sfactory in the current repository. Interactive by default;
--yes accepts detected defaults. --advanced additionally prompts for container
isolation and git pre-push hook installation. linked mode resolves runtime,
skills, schema, and context from the installed sfactory package so npm install
delivers updates; vendored copies them into the repository (the default for
non-Node projects and global/npx usage).`,
  doctor: `sfactory doctor [--json]

Audit environment, configuration, managed files, security posture, and GitHub
readiness. Warnings do not fail doctor but can block parts of the workflow.`,
  sync: `sfactory sync [--check] [--dry-run] [--force] [--package-scripts]

Install or update factory-managed files. --package-scripts also merges the
"factory": "sfactory" script alias into package.json.`,
  uninstall: `sfactory uninstall [--dry-run] [--force] [--include-config]

Remove factory-managed files. Config is preserved unless --include-config is
passed (the config is backed up before removal).`,
  recover: `sfactory recover [--force]

Inspect and recover from an interrupted sync/init/uninstall operation.`,
  worktree: `sfactory worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
  sfactory worktree create --pr <pr-number> [--json] [--no-fetch]
  sfactory worktree clean <issue-number> [--force] [--if-exists] [--delete-branch] [--json]
  sfactory worktree clean --pr <pr-number> [--force] [--if-exists] [--json]
  sfactory worktree status <issue-number> [--pr] [--json]
  sfactory worktree repair <issue-number> [--pr] [--json]
  sfactory worktree list [--json]
  sfactory worktree verify <issue-number> [--json]
  sfactory worktree prune [--json]

Create, inspect, repair, verify, and clean factory issue and PR worktrees.
Pass --pr to target PR worktrees instead of issue worktrees. Issue-only flags
(--reuse-branch, --delete-branch) are rejected together with --pr.`,
  issue: `sfactory issue inspect <issue-number> [--json]
  sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]
  sfactory issue mark-ready <issue-number>
  sfactory issue transition <issue-number> --to <lifecycle-label> [--json]

Inspect and drive the issue lifecycle. mark-ready is the only way to apply
factory:ready and is interactive by design; transition may move an issue to
factory:draft, factory:in-progress, factory:in-review, or factory:needs-human.`,
  pr: `sfactory pr inspect <pr-number> [--json]
  sfactory pr approve <pr-number>
  sfactory pr verify <pr-number> [--json]
  sfactory pr exec <pr-number> --command <command> [--json]
  sfactory pr apply-risk-label <pr-number> [--json]
  sfactory pr approvals list [--json]
  sfactory pr approvals revoke <pr-number> [--json]

Inspect, approve, and verify pull requests. approve is interactive and writes a
local approval artifact; approvals list/revoke manage those artifacts.`,
  labels: `sfactory labels create [--dry-run]
  sfactory labels check [--json]
  sfactory labels sync [--dry-run] [--json]

Manage the factory label set on GitHub. create only adds missing labels;
check reports missing or drifted labels; sync creates missing labels and
repairs drifted colors/descriptions.`,
  port: `sfactory port issue <number>
  sfactory port pr <number>

Print the deterministic factory port for an issue or PR number.`,
  context: `sfactory context [--json]

Print the project operating contract rendered live from .factory/config.json:
CLI invocation prefix, verification gate, GitHub repository selector, security
posture, high-risk paths, and workflow invocations. In linked install mode this
is the canonical always-up-to-date replacement for .factory/context.md.`,
  skill: `sfactory skill <name>
  sfactory skill list [--json]

Print the authoritative prompt for a factory skill (factory-spec, factory-run,
factory-triage, factory-review) from the installed sfactory package. Linked-mode
skill stubs invoke this command so prompt updates ship with npm install.`,
};

/**
 * Rejects positional arguments a command does not use. Without this check a
 * stray positional (for example `sfactory sync check`, missing the dashes)
 * would be silently ignored while a mutating command runs — a dangerous
 * surprise for repository-mutating operations.
 */
function assertNoUnexpectedPositionals(
  command: keyof typeof COMMAND_HELP,
  extras: (string | undefined)[],
): void {
  const unexpected = extras.filter((entry) => entry !== undefined);
  if (unexpected.length > 0) {
    throw new FactoryError(
      "CLI_USAGE",
      `sfactory ${command} received unexpected positional argument(s): ${unexpected.join(" ")}\n\n${COMMAND_HELP[command]}`,
    );
  }
}

/**
 * Best-effort resolution of the trusted primary checkout. Falls back to the
 * given directory outside git worktree layouts so `sfactory context` still
 * renders for unlinked checkouts and non-worktree usage.
 */
function primaryCheckoutRoot(cwd: string): string {
  try {
    return getPrimaryCheckoutRoot(cwd);
  } catch {
    return cwd;
  }
}

function help(): string {
  return `sfactory ${packageVersion()}

Usage:
${Object.values(COMMAND_HELP)
  .map((block) => `  ${block.split("\n")[0]}`)
  .join("\n")}

Run \`sfactory <command> --help\` or \`sfactory help <command>\` for
command-specific usage.

Global options:
  --cwd <path>       Run against another repository checkout
  -h, --help         Show help
  -v, --version      Show version
`;
}

const cliOptions = {
  cwd: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  yes: { type: "boolean", short: "y" },
  "dry-run": { type: "boolean" },
  force: { type: "boolean" },
  "verify-command": { type: "string" },
  "skip-package-scripts": { type: "boolean" },
  "install-git-hooks": { type: "boolean" },
  "no-install-git-hooks": { type: "boolean" },
  templates: { type: "boolean" },
  "no-templates": { type: "boolean" },
  "copy-config": { type: "boolean" },
  "setup-commands": { type: "boolean" },
  "no-copy-config": { type: "boolean" },
  "no-setup-commands": { type: "boolean" },
  agents: { type: "string" },
  "agent-hooks": { type: "boolean" },
  "no-agent-hooks": { type: "boolean" },
  "agent-skills": { type: "boolean" },
  "no-agent-skills": { type: "boolean" },
  "agent-instructions": { type: "boolean" },
  "no-agent-instructions": { type: "boolean" },
  "no-fetch": { type: "boolean" },
  remote: { type: "string" },
  "install-mode": { type: "string" },
  "include-config": { type: "boolean" },
  check: { type: "boolean" },
  "package-scripts": { type: "boolean" },
  json: { type: "boolean" },
  pr: { type: "boolean" },
  "if-exists": { type: "boolean" },
  "reuse-branch": { type: "boolean" },
  "delete-branch": { type: "boolean" },
  command: { type: "string" },
  to: { type: "string" },
  state: { type: "string" },
  limit: { type: "string" },
  advanced: { type: "boolean" },
} as const;

type CliValues = Record<string, string | boolean | undefined>;

function parseCliArgs(argv: string[]): { values: CliValues; positional: string[] } {
  try {
    const parsed = parseArgs({
      args: argv,
      options: cliOptions,
      allowPositionals: true,
      strict: true,
    });
    return { values: parsed.values, positional: parsed.positionals };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const missing = message.match(/^Option '(--[^']+) <value>' argument missing/);
    if (missing)
      throw new FactoryError("CLI_USAGE", `missing value for ${missing[1]}`, { cause: error });
    const unknown = message.match(/^Unknown option '([^']+)'/);
    if (unknown)
      throw new FactoryError("CLI_USAGE", `unknown option: ${unknown[1]}`, { cause: error });
    throw error;
  }
}

function bool(values: CliValues, name: string): boolean {
  return values[name] === true;
}

function stringFlag(values: CliValues, name: string): string | undefined {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

const GLOBAL_FLAGS = new Set(["cwd", "help", "version"]);

function assertAllowedFlags(values: CliValues, command: string, allowed: string[]): void {
  const permitted = new Set([...GLOBAL_FLAGS, ...allowed]);
  for (const name of Object.keys(values)) {
    if (values[name] === undefined) continue;
    if (!permitted.has(name)) {
      throw new FactoryError("CLI_USAGE", `unknown option for '${command}': --${name}`);
    }
  }
}

function assertNoConflictingFlags(values: CliValues, pairs: [string, string][]): void {
  for (const [positive, negative] of pairs) {
    if (bool(values, positive) && bool(values, negative)) {
      throw new FactoryError("CLI_USAGE", `conflicting options: --${positive} and --${negative}`);
    }
  }
}

function printInitResult(result: InitResult, projectCwd: string): void {
  if (result.dryRun) {
    process.stdout.write(`Dry run: would initialize sfactory config: ${result.configPath}\n`);
    process.stdout.write("No files or git configuration were changed.\n");
    if (result.syncChanged.length > 0) {
      process.stdout.write(
        `Would change files:\n${result.syncChanged.map((item) => `- ${item}`).join("\n")}\n`,
      );
    }
    const projectedGaps: string[] = [];
    if (!result.config.verifyCommand) projectedGaps.push("verify command is not configured");
    if (projectedGaps.length > 0) {
      process.stdout.write(
        `Projected readiness gaps:\n${projectedGaps.map((item) => `- ${item}`).join("\n")}\n`,
      );
    }
    process.stdout.write("Next: rerun without --dry-run to install the factory files.\n");
    return;
  }

  process.stdout.write(`Initialized sfactory config: ${result.configPath}\n`);
  if (result.backupPath) {
    process.stdout.write(`Backed up previous config: ${result.backupPath}\n`);
  }
  if (result.syncChanged.length > 0) {
    process.stdout.write(
      `Changed files:\n${result.syncChanged.map((item) => `- ${item}`).join("\n")}\n`,
    );
  }

  const doctor = runDoctor(projectCwd);
  const gaps = doctor.checks.filter((check) => !check.ok);
  if (gaps.length > 0) {
    process.stdout.write("Readiness gaps:\n");
    for (const check of gaps) {
      process.stdout.write(
        `- ${check.required ? "fail" : "warn"} ${check.name}: ${check.detail}\n`,
      );
    }
  } else {
    process.stdout.write("Readiness: no gaps detected.\n");
  }
  const nextSteps: string[] = [];
  if (result.syncChanged.length > 0) nextSteps.push("review and commit the generated files");
  if (!result.config.verifyCommand) {
    nextSteps.push(
      "set verifyCommand in .factory/config.json (examples: npm run verify, make verify)",
    );
  }
  if (gaps.some((check) => check.name === "labels")) {
    nextSteps.push("configure the GitHub remote/gh access and run `sfactory labels create`");
  }
  nextSteps.push(
    result.config.agents.skills && result.config.agents.targets.length > 0
      ? "create or refine a `factory:draft` issue with `factory-spec` before running `factory-run`"
      : "create or refine a `factory:draft` issue manually and mark it `factory:ready` before implementation",
  );
  process.stdout.write(`Next steps:\n${nextSteps.map((step) => `- ${step}`).join("\n")}\n`);
}

function hasRecordedOperation(projectCwd: string): boolean {
  try {
    return readOperationJournal(projectCwd) !== null;
  } catch {
    return false;
  }
}

const WORKTREE_SUBCOMMAND_FLAGS: Record<string, string[]> = {
  create: ["json", "no-fetch", "pr", "reuse-branch"],
  clean: ["json", "force", "if-exists", "pr", "delete-branch"],
  status: ["json", "pr"],
  repair: ["json", "pr"],
  list: ["json"],
  verify: ["json"],
  prune: ["json"],
};

const ISSUE_SUBCOMMAND_FLAGS: Record<string, string[]> = {
  inspect: ["json"],
  list: ["json", "state", "limit"],
  "mark-ready": [],
  transition: ["json", "to"],
};

const PR_SUBCOMMAND_FLAGS: Record<string, string[]> = {
  inspect: ["json"],
  approve: [],
  verify: ["json"],
  exec: ["json", "command"],
  "apply-risk-label": ["json"],
  approvals: ["json"],
};

function assertSubcommandFlags(
  values: CliValues,
  command: string,
  table: Record<string, string[]>,
  subcommand: string | undefined,
  helpText: string,
): void {
  const flags = subcommand ? table[subcommand] : undefined;
  if (!flags) {
    throw new FactoryError(
      "CLI_USAGE",
      `invalid ${command} subcommand: ${subcommand ?? "(none)"}\n\n${helpText}`,
    );
  }
  assertAllowedFlags(values, `${command} ${subcommand}`, flags);
}

async function main(): Promise<void> {
  const { values, positional } = parseCliArgs(process.argv.slice(2));
  if (bool(values, "version")) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  const [command, subcommand, ...rest] = positional;

  if (command === "help") {
    const target = subcommand ?? "";
    if (target && COMMAND_HELP[target]) {
      process.stdout.write(`${COMMAND_HELP[target]}\n`);
    } else {
      process.stdout.write(help());
    }
    return;
  }
  if (bool(values, "help")) {
    if (command && COMMAND_HELP[command]) {
      process.stdout.write(`${COMMAND_HELP[command]}\n`);
    } else {
      process.stdout.write(help());
    }
    return;
  }
  if (positional.length === 0) {
    process.stdout.write(help());
    return;
  }

  const cwd = path.resolve(stringFlag(values, "cwd") ?? process.cwd());
  const projectCwd = getRepositoryRoot(cwd) ?? cwd;

  if (command === "init") {
    assertNoUnexpectedPositionals("init", [subcommand, ...rest]);
    assertAllowedFlags(values, "init", [
      "yes",
      "dry-run",
      "force",
      "verify-command",
      "skip-package-scripts",
      "install-git-hooks",
      "no-install-git-hooks",
      "templates",
      "no-templates",
      "copy-config",
      "setup-commands",
      "no-copy-config",
      "no-setup-commands",
      "agents",
      "agent-hooks",
      "no-agent-hooks",
      "agent-skills",
      "no-agent-skills",
      "agent-instructions",
      "no-agent-instructions",
      "remote",
      "no-fetch",
      "advanced",
      "install-mode",
    ]);
    assertNoConflictingFlags(values, [
      ["install-git-hooks", "no-install-git-hooks"],
      ["templates", "no-templates"],
      ["copy-config", "no-copy-config"],
      ["setup-commands", "no-setup-commands"],
      ["agent-hooks", "no-agent-hooks"],
      ["agent-skills", "no-agent-skills"],
      ["agent-instructions", "no-agent-instructions"],
    ]);
    const result = await initProject({
      cwd: projectCwd,
      yes: bool(values, "yes"),
      dryRun: bool(values, "dry-run"),
      force: bool(values, "force"),
      ...(stringFlag(values, "verify-command")
        ? { verifyCommand: stringFlag(values, "verify-command") }
        : {}),
      skipPackageScripts: bool(values, "skip-package-scripts"),
      installGitHooks: bool(values, "install-git-hooks"),
      noInstallGitHooks: bool(values, "no-install-git-hooks"),
      templates: bool(values, "templates"),
      noTemplates: bool(values, "no-templates"),
      copyConfig: bool(values, "copy-config"),
      setupCommands: bool(values, "setup-commands"),
      noCopyConfig: bool(values, "no-copy-config"),
      noSetupCommands: bool(values, "no-setup-commands"),
      ...(stringFlag(values, "agents") !== undefined
        ? { agents: stringFlag(values, "agents") }
        : {}),
      agentHooks: bool(values, "agent-hooks"),
      noAgentHooks: bool(values, "no-agent-hooks"),
      agentSkills: bool(values, "agent-skills"),
      noAgentSkills: bool(values, "no-agent-skills"),
      agentInstructions: bool(values, "agent-instructions"),
      noAgentInstructions: bool(values, "no-agent-instructions"),
      ...(stringFlag(values, "remote") !== undefined
        ? { remote: stringFlag(values, "remote") }
        : {}),
      noFetch: bool(values, "no-fetch"),
      advanced: bool(values, "advanced"),
      ...(stringFlag(values, "install-mode") !== undefined
        ? { installMode: stringFlag(values, "install-mode") }
        : {}),
    });
    if (result.conflicts.length > 0) {
      throw new FactoryError(
        "SYNC_CONFLICT",
        `sync conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}`,
      );
    }
    printInitResult(result, projectCwd);
    return;
  }

  if (command === "doctor") {
    assertNoUnexpectedPositionals("doctor", [subcommand, ...rest]);
    assertAllowedFlags(values, "doctor", ["json"]);
    const result = runDoctor(projectCwd);
    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.doctor-report`, ...result }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(formatDoctorReport(result));
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === "sync") {
    assertNoUnexpectedPositionals("sync", [subcommand, ...rest]);
    assertAllowedFlags(values, "sync", ["check", "dry-run", "force", "package-scripts"]);
    const result = syncProject(projectCwd, {
      check: bool(values, "check"),
      dryRun: bool(values, "dry-run"),
      force: bool(values, "force"),
      packageScripts: bool(values, "package-scripts"),
    });
    for (const action of result.actions) process.stdout.write(`${action}\n`);
    if (result.conflicts.length > 0) {
      process.stderr.write(
        `[SYNC_CONFLICT] conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (bool(values, "check") && result.changed.length > 0) process.exitCode = 1;
    if (!bool(values, "check") && !bool(values, "dry-run")) {
      // Post-sync verification: a mutating sync is the one command users run
      // after upgrades, so surface broken hook wiring immediately instead of
      // requiring a separate doctor pass.
      try {
        const probes = probeConfiguredHooks(projectCwd, loadConfig(projectCwd));
        const failed = probes.filter((probe) => probe.required && !probe.ok);
        if (failed.length > 0) {
          process.stderr.write(
            `post-sync hook verification failed:\n${failed
              .map((probe) => `- ${probe.target} (${probe.kind}): ${probe.detail}`)
              .join("\n")}\n`,
          );
          process.stderr.write(
            "run npm install if the sfactory package is missing, then sfactory doctor for a full audit\n",
          );
          process.exitCode = 1;
        }
      } catch {
        // Config unreadable or no hook targets: doctor remains the audit path.
      }
    }
    return;
  }

  if (command === "uninstall") {
    assertNoUnexpectedPositionals("uninstall", [subcommand, ...rest]);
    assertAllowedFlags(values, "uninstall", ["dry-run", "force", "include-config"]);
    const result = uninstallProject(projectCwd, {
      dryRun: bool(values, "dry-run"),
      force: bool(values, "force"),
      includeConfig: bool(values, "include-config"),
    });
    for (const action of result.actions) process.stdout.write(`${action}\n`);
    if (result.conflicts.length === 0) {
      const configPath = configPathFor(projectCwd);
      const preservingConfig = existsSync(configPath) && !bool(values, "include-config");
      if (bool(values, "dry-run")) {
        process.stdout.write("Dry run only; no files were changed by uninstall.\n");
      }
      if (preservingConfig) {
        process.stdout.write(
          `Config preserved at ${configPath}. Do not rerun doctor or sync unless reinstalling; doctor will report removed managed files and sync will recreate factory state. Use uninstall --include-config after review to back up and remove the config.\n`,
        );
      } else if (bool(values, "include-config")) {
        process.stdout.write(
          "Config removal was requested; any backed-up config remains under .factory/backups until cleaned manually.\n",
        );
      }
      process.stdout.write(
        "Removing the npm dependency or global sfactory installation is a separate package-manager step.\n",
      );
    }
    if (result.conflicts.length > 0) {
      process.stderr.write(
        `[SYNC_CONFLICT] conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
      );
      process.exitCode = 1;
    }
    return;
  }

  if (command === "recover") {
    assertNoUnexpectedPositionals("recover", [subcommand, ...rest]);
    assertAllowedFlags(values, "recover", ["force"]);
    const recovery = recoverProject(projectCwd, { force: bool(values, "force") });
    process.stdout.write(`${recovery.message}\n`);
    if (recovery.journal) {
      process.stdout.write(
        `Recorded operation: ${recovery.journal.operation} at ${recovery.journal.startedAt} (pid ${recovery.journal.pid})\n`,
      );
    }
    if (recovery.result) {
      for (const action of recovery.result.actions) process.stdout.write(`${action}\n`);
      if (recovery.result.conflicts.length > 0) {
        process.stderr.write(
          `[SYNC_CONFLICT] conflicts:\n${recovery.result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
        );
        process.exitCode = 1;
        return;
      }
    }
    if (recovery.status === "requires-force") process.exitCode = 1;
    return;
  }

  if (command === "worktree") {
    const subcommandFlags = subcommand ? WORKTREE_SUBCOMMAND_FLAGS[subcommand] : undefined;
    if (!subcommandFlags) {
      throw new FactoryError(
        "CLI_USAGE",
        `invalid worktree subcommand: ${subcommand ?? "(none)"}\n\n${COMMAND_HELP.worktree}`,
      );
    }
    assertAllowedFlags(values, `worktree ${subcommand}`, subcommandFlags);
    const isPr = bool(values, "pr");
    if (isPr && bool(values, "reuse-branch")) {
      throw new FactoryError("CLI_USAGE", "--reuse-branch cannot be combined with --pr");
    }
    if (isPr && bool(values, "delete-branch")) {
      throw new FactoryError("CLI_USAGE", "--delete-branch cannot be combined with --pr");
    }
    const json = bool(values, "json");
    if (subcommand === "create" && rest[0]) {
      assertNoUnexpectedPositionals("worktree", rest.slice(isPr ? 1 : 3));
      printWorktreeResult(
        isPr
          ? createPrWorktree(cwd, rest[0], { noFetch: bool(values, "no-fetch") })
          : createIssueWorktree(cwd, rest[0], rest[1], rest[2], {
              noFetch: bool(values, "no-fetch"),
              reuseBranch: bool(values, "reuse-branch"),
            }),
        json,
      );
      return;
    }
    if (subcommand === "clean" && rest[0]) {
      assertNoUnexpectedPositionals("worktree", rest.slice(1));
      printWorktreeResult(
        isPr
          ? cleanPrWorktree(cwd, rest[0], {
              force: bool(values, "force"),
              ifExists: bool(values, "if-exists"),
            })
          : cleanIssueWorktree(cwd, rest[0], {
              force: bool(values, "force"),
              ifExists: bool(values, "if-exists"),
              deleteBranch: bool(values, "delete-branch"),
            }),
        json,
      );
      return;
    }
    if (subcommand === "status" && rest[0]) {
      assertNoUnexpectedPositionals("worktree", rest.slice(1));
      printWorktreeStatus(worktreeStatus(cwd, rest[0], isPr ? "pr" : "issue"), json);
      return;
    }
    if (subcommand === "repair" && rest[0]) {
      assertNoUnexpectedPositionals("worktree", rest.slice(1));
      printWorktreeRepair(repairWorktree(cwd, rest[0], isPr ? "pr" : "issue"), json);
      return;
    }
    if (subcommand === "list") {
      assertNoUnexpectedPositionals("worktree", rest);
      printWorktreeList(listFactoryWorktrees(cwd), json);
      return;
    }
    if (subcommand === "verify" && rest[0]) {
      assertNoUnexpectedPositionals("worktree", rest.slice(1));
      verifyIssueWorktreeCli(cwd, rest[0], json);
      return;
    }
    if (subcommand === "prune") {
      assertNoUnexpectedPositionals("worktree", rest);
      printWorktreePrune(pruneFactoryWorktrees(cwd), json);
      return;
    }
    throw new FactoryError(
      "CLI_USAGE",
      `worktree ${subcommand} requires a number argument\n\n${COMMAND_HELP.worktree}`,
    );
  }

  if (command === "issue") {
    assertSubcommandFlags(values, "issue", ISSUE_SUBCOMMAND_FLAGS, subcommand, COMMAND_HELP.issue!);
    if (subcommand === "inspect" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      inspectIssueCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "list") {
      assertNoUnexpectedPositionals("issue", rest);
      const limitValue = stringFlag(values, "limit");
      listIssuesCli(cwd, {
        ...(stringFlag(values, "state") ? { state: stringFlag(values, "state") } : {}),
        ...(limitValue !== undefined ? { limit: parsePositiveInteger(limitValue, "--limit") } : {}),
        json: bool(values, "json"),
      });
      return;
    }
    if (subcommand === "mark-ready" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      await markIssueReadyCli(cwd, rest[0]);
      return;
    }
    if (subcommand === "transition" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      transitionIssueCli(cwd, rest[0], stringFlag(values, "to"), bool(values, "json"));
      return;
    }
    throw new FactoryError("CLI_USAGE", `invalid issue command\n\n${COMMAND_HELP.issue}`);
  }

  if (command === "pr") {
    assertSubcommandFlags(values, "pr", PR_SUBCOMMAND_FLAGS, subcommand, COMMAND_HELP.pr!);
    if (subcommand === "inspect" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      inspectPrCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "approve" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      await approvePrCli(cwd, rest[0]);
      return;
    }
    if (subcommand === "verify" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      verifyPrCli(cwd, rest[0], undefined, bool(values, "json"));
      return;
    }
    if (subcommand === "exec" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      const execCommand = stringFlag(values, "command");
      if (!execCommand) throw new FactoryError("CLI_USAGE", "pr exec requires --command <command>");
      verifyPrCli(cwd, rest[0], execCommand, bool(values, "json"));
      return;
    }
    if (subcommand === "apply-risk-label" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      applyPrRiskLabelCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "approvals") {
      const action = rest[0];
      if (action === "list") {
        assertNoUnexpectedPositionals("pr", rest.slice(1));
        listPrApprovalsCli(cwd, bool(values, "json"));
        return;
      }
      if (action === "revoke" && rest[1]) {
        assertNoUnexpectedPositionals("pr", rest.slice(2));
        revokePrApprovalsCli(cwd, rest[1], bool(values, "json"));
        return;
      }
      throw new FactoryError("CLI_USAGE", `invalid pr approvals command\n\n${COMMAND_HELP.pr}`);
    }
    throw new FactoryError("CLI_USAGE", `invalid pr command\n\n${COMMAND_HELP.pr}`);
  }

  if (command === "labels") {
    assertNoUnexpectedPositionals("labels", rest);
    if (subcommand === "create") {
      assertAllowedFlags(values, "labels create", ["dry-run"]);
      for (const action of createLabels(projectCwd, bool(values, "dry-run")))
        process.stdout.write(`${action}\n`);
      return;
    }
    if (subcommand === "check") {
      assertAllowedFlags(values, "labels check", ["json"]);
      const result = checkLabels(projectCwd);
      if (bool(values, "json")) {
        process.stdout.write(
          `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.labels-check`, ...result }, null, 2)}\n`,
        );
      } else if (result.error) {
        process.stdout.write(`${result.error}\n`);
      } else {
        for (const label of result.labels) {
          process.stdout.write(
            `${label.state === "present" ? "ok" : label.state} ${label.name}${label.state === "drifted" ? ` (color/description drift)` : ""}\n`,
          );
        }
        process.stdout.write(
          result.ok
            ? "All factory labels exist with matching colors and descriptions.\n"
            : "Run `sfactory labels sync` to create missing labels and repair drift.\n",
        );
      }
      if (!result.ok) process.exitCode = 1;
      return;
    }
    if (subcommand === "sync") {
      assertAllowedFlags(values, "labels sync", ["dry-run", "json"]);
      const result = syncLabels(projectCwd, bool(values, "dry-run"));
      if (bool(values, "json")) {
        process.stdout.write(
          `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.labels-sync`, ...result }, null, 2)}\n`,
        );
      } else {
        for (const action of result.actions) process.stdout.write(`${action}\n`);
      }
      if (!result.ok) process.exitCode = 1;
      return;
    }
    throw new FactoryError("CLI_USAGE", `invalid labels command\n\n${COMMAND_HELP.labels}`);
  }

  if (command === "port" && (subcommand === "issue" || subcommand === "pr") && rest[0]) {
    assertNoUnexpectedPositionals("port", rest.slice(1));
    assertAllowedFlags(values, "port", []);
    const number = parsePositiveInteger(rest[0], "port number argument");
    const config = loadConfig(projectCwd);
    process.stdout.write(`${resolveFactoryPort(subcommand, number, config.ports)}\n`);
    return;
  }

  if (command === "context") {
    assertNoUnexpectedPositionals("context", [subcommand, ...rest]);
    assertAllowedFlags(values, "context", ["json"]);
    printContextCommand(primaryCheckoutRoot(projectCwd), bool(values, "json"));
    return;
  }

  if (command === "skill") {
    assertNoUnexpectedPositionals("skill", rest);
    assertAllowedFlags(values, "skill", ["json"]);
    printSkillCommand(subcommand, bool(values, "json"));
    return;
  }

  throw new FactoryError("CLI_USAGE", `unknown command: ${positional.join(" ")}\n\n${help()}`);
}

main().catch((error: unknown) => {
  const code = factoryErrorCode(error);
  process.stderr.write(
    `error: ${code ? `[${code}] ` : ""}${sanitizeProcessOutput(error instanceof Error ? error.message : String(error))}\n`,
  );
  const argv = process.argv.slice(2);
  const cwdIndex = argv.indexOf("--cwd");
  const cwd = path.resolve(
    cwdIndex >= 0 && argv[cwdIndex + 1] ? argv[cwdIndex + 1]! : process.cwd(),
  );
  const projectCwd = getRepositoryRoot(cwd) ?? cwd;
  if (hasRecordedOperation(projectCwd)) {
    process.stderr.write(
      "recovery: an interrupted factory operation is recorded; run `sfactory recover` for recovery instructions\n",
    );
  }
  process.exitCode = 1;
});
