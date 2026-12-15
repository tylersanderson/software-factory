#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import { initProject, type InitResult } from "./cli/init.js";
import { runDoctor } from "./cli/doctor.js";
import { createLabels } from "./cli/labels.js";
import { printWorktreeResult } from "./cli/worktree-output.js";
import { getRepositoryRoot } from "./core/git.js";
import { parsePositiveInteger } from "./core/number.js";
import { packageVersion } from "./core/package-meta.js";
import { resolveFactoryPort } from "./core/ports.js";
import {
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
} from "./core/worktree.js";
import { runGuardExecCli } from "./hooks/guard-exec.js";
import { runSessionStartCli } from "./hooks/session-start.js";
import { syncProject } from "./sync/sync-project.js";

function help(): string {
  return `software-factory ${packageVersion()}

Usage:
  software-factory init [--yes] [--dry-run] [--force] [--verify-command <command>]
                        [--skip-package-scripts] [--install-git-hooks|--no-install-git-hooks]
                        [--templates|--no-templates] [--copy-config|--no-copy-config]
                        [--setup-commands|--no-setup-commands]
  software-factory doctor [--json]
  software-factory sync [--check] [--dry-run] [--force] [--package-scripts]
  software-factory worktree create <issue-number> [slug] [prefix] [--json]
  software-factory worktree clean <issue-number>
  software-factory worktree create-pr <pr-number> [--json] [--allow-untrusted]
                                                  [--allow-control-plane-changes]
  software-factory worktree clean-pr <pr-number>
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
  check: { type: "boolean" },
  "package-scripts": { type: "boolean" },
  json: { type: "boolean" },
  "allow-untrusted": { type: "boolean" },
  "allow-control-plane-changes": { type: "boolean" },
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
    if (missing) throw new Error(`missing value for ${missing[1]}`, { cause: error });
    const unknown = message.match(/^Unknown option '([^']+)'/);
    if (unknown) throw new Error(`unknown option: ${unknown[1]}`, { cause: error });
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
      throw new Error(`unknown option for '${command}': --${name}`);
    }
  }
}

function assertNoConflictingFlags(values: CliValues, pairs: [string, string][]): void {
  for (const [positive, negative] of pairs) {
    if (bool(values, positive) && bool(values, negative)) {
      throw new Error(`conflicting options: --${positive} and --${negative}`);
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
  process.stdout.write(
    "Next steps: review and commit the generated files; run `software-factory labels create` if labels are missing.\n",
  );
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
    ]);
    assertNoConflictingFlags(values, [
      ["install-git-hooks", "no-install-git-hooks"],
      ["templates", "no-templates"],
      ["copy-config", "no-copy-config"],
      ["setup-commands", "no-setup-commands"],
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
    });
    if (result.conflicts.length > 0) {
      throw new Error(`sync conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}`);
    }
    printInitResult(result, projectCwd);
    return;
  }

  if (command === "doctor") {
    assertAllowedFlags(values, "doctor", ["json"]);
    const result = runDoctor(projectCwd);
    if (bool(values, "json")) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      for (const check of result.checks) {
        process.stdout.write(
          `${check.ok ? "ok" : check.required ? "fail" : "warn"} ${check.name}: ${check.detail}\n`,
        );
      }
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
        `conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (bool(values, "check") && result.changed.length > 0) process.exitCode = 1;
    return;
  }

  if (command === "worktree") {
    assertAllowedFlags(values, "worktree", [
      "json",
      "allow-untrusted",
      "allow-control-plane-changes",
    ]);
    if (
      subcommand !== "create-pr" &&
      (bool(values, "allow-untrusted") || bool(values, "allow-control-plane-changes"))
    ) {
      throw new Error(
        "--allow-untrusted and --allow-control-plane-changes apply only to create-pr",
      );
    }
    const json = bool(values, "json");
    if (subcommand === "create" && rest[0]) {
      printWorktreeResult(createIssueWorktree(cwd, rest[0], rest[1], rest[2]), json);
      return;
    }
    if (subcommand === "clean" && rest[0]) {
      printWorktreeResult(cleanIssueWorktree(cwd, rest[0]), json);
      return;
    }
    if (subcommand === "create-pr" && rest[0]) {
      printWorktreeResult(
        createPrWorktree(cwd, rest[0], {
          allowUntrusted: bool(values, "allow-untrusted"),
          allowControlPlaneChanges: bool(values, "allow-control-plane-changes"),
        }),
        json,
      );
      return;
    }
    if (subcommand === "clean-pr" && rest[0]) {
      printWorktreeResult(cleanPrWorktree(cwd, rest[0]), json);
      return;
    }
    throw new Error("invalid worktree command; run software-factory --help");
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
    process.stdout.write(`${resolveFactoryPort(subcommand, number)}\n`);
    return;
  }

  if (command === "guard-exec") {
    assertAllowedFlags(values, "guard-exec", []);
    await runGuardExecCli();
    return;
  }
  if (command === "session-start") {
    assertAllowedFlags(values, "session-start", []);
    runSessionStartCli();
    return;
  }

  throw new Error(`unknown command: ${positional.join(" ")}\n\n${help()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
