#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { initProject, type InitResult } from "./cli/init.js";
import { runDoctor } from "./cli/doctor.js";
import { createLabels } from "./cli/labels.js";
import {
  printWorktreePrune,
  printWorktreeRepair,
  printWorktreeResult,
  printWorktreeStatus,
} from "./cli/worktree-output.js";
import { configPathFor, loadConfig } from "./core/config.js";
import { FactoryError, factoryErrorCode } from "./core/errors.js";
import { getRepositoryRoot } from "./core/git.js";
import { parsePositiveInteger } from "./core/number.js";
import { packageVersion } from "./core/package-meta.js";
import { resolveFactoryPort } from "./core/ports.js";
import { sanitizeProcessOutput } from "./core/output-safety.js";
import {
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
  pruneFactoryWorktrees,
  repairWorktree,
  worktreeStatus,
} from "./core/worktree.js";
import { runGuardExecCli } from "./hooks/guard-exec.js";
import { runSessionStartCli } from "./hooks/session-start.js";
import { syncProject } from "./sync/sync-project.js";
import { uninstallProject } from "./sync/uninstall.js";
import { recoverProject } from "./sync/recover.js";
import {
  applyPrRiskLabelCli,
  approvePrCli,
  inspectIssueCli,
  inspectPrCli,
  markIssueReadyCli,
  transitionIssueCli,
  verifyIssueWorktreeCli,
  verifyPrCli,
} from "./cli/security-commands.js";
import { readOperationJournal } from "./sync/journal.js";

function help(): string {
  return `software-factory ${packageVersion()}

Usage:
  software-factory init [--yes] [--dry-run] [--force] [--verify-command <command>]
                        [--skip-package-scripts] [--install-git-hooks|--no-install-git-hooks]
                        [--templates|--no-templates] [--copy-config|--no-copy-config]
                        [--setup-commands|--no-setup-commands] [--agents <targets>]
                        [--agent-hooks|--no-agent-hooks] [--agent-skills|--no-agent-skills]
                        [--agent-instructions|--no-agent-instructions]
                        [--remote <name>] [--no-fetch]
  software-factory doctor [--json]
  software-factory sync [--check] [--dry-run] [--force] [--package-scripts]
  software-factory uninstall [--dry-run] [--force] [--include-config]
  software-factory recover [--force]
  software-factory worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
  software-factory worktree clean <issue-number> [--force] [--if-exists] [--delete-branch]
  software-factory worktree create-pr <pr-number> [--json] [--no-fetch] [--allow-untrusted]
                                                  [--allow-control-plane-changes]
  software-factory worktree clean-pr <pr-number> [--force] [--if-exists]
  software-factory worktree status <issue-number> [--json]
  software-factory worktree status-pr <pr-number> [--json]
  software-factory worktree repair <issue-number> [--json]
  software-factory worktree repair-pr <pr-number> [--json]
  software-factory worktree verify <issue-number> [--json]
  software-factory worktree prune [--json]
  software-factory issue inspect <issue-number> [--json]
  software-factory issue mark-ready <issue-number>
  software-factory issue transition <issue-number> --to <lifecycle-label> [--json]
  software-factory pr inspect <pr-number> [--json]
  software-factory pr approve <pr-number>
  software-factory pr verify <pr-number> [--json]
  software-factory pr exec <pr-number> --command <command> [--json]
  software-factory pr apply-risk-label <pr-number> [--json]
  software-factory labels create [--dry-run]
  software-factory port issue <number>
  software-factory port pr <number>
  software-factory guard-exec
  software-factory session-start

Global options:
  --cwd <path>       Run against another repository checkout
  --help             Show help
  --version          Show version
`;
}

const cliOptions = {
  cwd: { type: "string" },
  help: { type: "boolean" },
  version: { type: "boolean" },
  yes: { type: "boolean" },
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
  "include-config": { type: "boolean" },
  check: { type: "boolean" },
  "package-scripts": { type: "boolean" },
  json: { type: "boolean" },
  "allow-untrusted": { type: "boolean" },
  "allow-control-plane-changes": { type: "boolean" },
  "if-exists": { type: "boolean" },
  "reuse-branch": { type: "boolean" },
  "delete-branch": { type: "boolean" },
  command: { type: "string" },
  to: { type: "string" },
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
    process.stdout.write(
      `Dry run: would initialize software-factory config: ${result.configPath}\n`,
    );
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

  process.stdout.write(`Initialized software-factory config: ${result.configPath}\n`);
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
    nextSteps.push(
      "configure the GitHub remote/gh access and run `software-factory labels create`",
    );
  }
  nextSteps.push(
    result.config.agents.skills && result.config.agents.targets.length > 0
      ? "create or refine a `spec:draft` issue with `factory-spec` before running `factory-run`"
      : "create or refine a `spec:draft` issue manually and mark it `factory:ready` before implementation",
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

async function main(): Promise<void> {
  const { values, positional } = parseCliArgs(process.argv.slice(2));
  if (bool(values, "version")) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  if (bool(values, "help") || positional.length === 0) {
    process.stdout.write(help());
    return;
  }

  const cwd = path.resolve(stringFlag(values, "cwd") ?? process.cwd());
  const projectCwd = getRepositoryRoot(cwd) ?? cwd;
  const [command, subcommand, ...rest] = positional;

  if (command === "init") {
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
    assertAllowedFlags(values, "doctor", ["json"]);
    const result = runDoctor(projectCwd);
    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify({ schemaVersion: 1, type: "software-factory.doctor-report", ...result }, null, 2)}\n`,
      );
    } else {
      for (const check of result.checks) {
        process.stdout.write(
          `${check.ok ? "ok" : check.required ? "fail" : "warn"} ${check.name}: ${check.detail}\n`,
        );
      }
      const failures = result.checks.filter((check) => !check.ok && check.required).length;
      const warnings = result.checks.filter((check) => !check.ok && !check.required).length;
      process.stdout.write(
        `Summary: ${failures} required failure(s), ${warnings} readiness warning(s); warnings do not fail doctor but can block parts of the GitHub or PR workflow.\n`,
      );
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === "sync") {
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
    return;
  }

  if (command === "uninstall") {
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
        "Removing the npm dependency or global software-factory installation is a separate package-manager step.\n",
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
    assertAllowedFlags(values, "worktree", [
      "json",
      "allow-untrusted",
      "allow-control-plane-changes",
      "force",
      "if-exists",
      "no-fetch",
      "reuse-branch",
      "delete-branch",
      "command",
    ]);
    if (
      subcommand !== "create-pr" &&
      (bool(values, "allow-untrusted") || bool(values, "allow-control-plane-changes"))
    ) {
      throw new FactoryError(
        "CLI_USAGE",
        "--allow-untrusted and --allow-control-plane-changes apply only to create-pr",
      );
    }
    if (subcommand !== "create" && bool(values, "reuse-branch")) {
      throw new FactoryError("CLI_USAGE", "--reuse-branch applies only to worktree create");
    }
    if (subcommand !== "clean" && bool(values, "delete-branch")) {
      throw new FactoryError("CLI_USAGE", "--delete-branch applies only to worktree clean");
    }
    const json = bool(values, "json");
    if (subcommand === "create" && rest[0]) {
      printWorktreeResult(
        createIssueWorktree(cwd, rest[0], rest[1], rest[2], {
          noFetch: bool(values, "no-fetch"),
          reuseBranch: bool(values, "reuse-branch"),
        }),
        json,
      );
      return;
    }
    if (subcommand === "clean" && rest[0]) {
      printWorktreeResult(
        cleanIssueWorktree(cwd, rest[0], {
          force: bool(values, "force"),
          ifExists: bool(values, "if-exists"),
          deleteBranch: bool(values, "delete-branch"),
        }),
        json,
      );
      return;
    }
    if (subcommand === "create-pr" && rest[0]) {
      printWorktreeResult(
        createPrWorktree(cwd, rest[0], {
          allowUntrusted: bool(values, "allow-untrusted"),
          allowControlPlaneChanges: bool(values, "allow-control-plane-changes"),
          noFetch: bool(values, "no-fetch"),
        }),
        json,
      );
      return;
    }
    if (subcommand === "clean-pr" && rest[0]) {
      printWorktreeResult(
        cleanPrWorktree(cwd, rest[0], {
          force: bool(values, "force"),
          ifExists: bool(values, "if-exists"),
        }),
        json,
      );
      return;
    }
    if (subcommand === "status" && rest[0]) {
      printWorktreeStatus(worktreeStatus(cwd, rest[0], "issue"), json);
      return;
    }
    if (subcommand === "status-pr" && rest[0]) {
      printWorktreeStatus(worktreeStatus(cwd, rest[0], "pr"), json);
      return;
    }
    if (subcommand === "repair" && rest[0]) {
      printWorktreeRepair(repairWorktree(cwd, rest[0], "issue"), json);
      return;
    }
    if (subcommand === "repair-pr" && rest[0]) {
      printWorktreeRepair(repairWorktree(cwd, rest[0], "pr"), json);
      return;
    }
    if (subcommand === "verify" && rest[0]) {
      verifyIssueWorktreeCli(cwd, rest[0], json);
      return;
    }
    if (subcommand === "prune") {
      printWorktreePrune(pruneFactoryWorktrees(cwd), json);
      return;
    }
    throw new FactoryError("CLI_USAGE", "invalid worktree command; run software-factory --help");
  }

  if (command === "issue") {
    assertAllowedFlags(values, "issue", ["json", "to"]);
    if (subcommand === "inspect" && rest[0]) {
      inspectIssueCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "mark-ready" && rest[0]) {
      if (bool(values, "json"))
        throw new FactoryError("CLI_USAGE", "--json is not supported for interactive mark-ready");
      await markIssueReadyCli(cwd, rest[0]);
      return;
    }
    if (subcommand === "transition" && rest[0]) {
      transitionIssueCli(cwd, rest[0], stringFlag(values, "to"), bool(values, "json"));
      return;
    }
    throw new FactoryError("CLI_USAGE", "invalid issue command; run software-factory --help");
  }

  if (command === "pr") {
    assertAllowedFlags(values, "pr", ["json", "command"]);
    if (subcommand === "inspect" && rest[0]) {
      inspectPrCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "approve" && rest[0]) {
      if (bool(values, "json"))
        throw new FactoryError("CLI_USAGE", "--json is not supported for interactive approval");
      await approvePrCli(cwd, rest[0]);
      return;
    }
    if (subcommand === "verify" && rest[0]) {
      verifyPrCli(cwd, rest[0], undefined, bool(values, "json"));
      return;
    }
    if (subcommand === "exec" && rest[0]) {
      const execCommand = stringFlag(values, "command");
      if (!execCommand) throw new FactoryError("CLI_USAGE", "pr exec requires --command <command>");
      verifyPrCli(cwd, rest[0], execCommand, bool(values, "json"));
      return;
    }
    if (subcommand === "apply-risk-label" && rest[0]) {
      applyPrRiskLabelCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    throw new FactoryError("CLI_USAGE", "invalid pr command; run software-factory --help");
  }

  if (command === "labels" && subcommand === "create") {
    assertAllowedFlags(values, "labels", ["dry-run"]);
    for (const action of createLabels(projectCwd, bool(values, "dry-run")))
      process.stdout.write(`${action}\n`);
    return;
  }

  if (command === "port" && (subcommand === "issue" || subcommand === "pr") && rest[0]) {
    assertAllowedFlags(values, "port", []);
    const number = parsePositiveInteger(rest[0], "port number argument");
    const config = loadConfig(projectCwd);
    process.stdout.write(`${resolveFactoryPort(subcommand, number, config.ports)}\n`);
    return;
  }

  if (command === "guard-exec") {
    assertAllowedFlags(values, "guard-exec", []);
    process.exitCode = await runGuardExecCli();
    return;
  }
  if (command === "session-start") {
    assertAllowedFlags(values, "session-start", []);
    await runSessionStartCli();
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
      "recovery: an interrupted factory operation is recorded; run `software-factory recover` for recovery instructions\n",
    );
  }
  process.exitCode = 1;
});
