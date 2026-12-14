#!/usr/bin/env node
import path from "node:path";
import { initProject } from "./cli/init.js";
import { runDoctor } from "./cli/doctor.js";
import { createLabels } from "./cli/labels.js";
import { printWorktreeResult } from "./cli/worktree.js";
import { getRepositoryRoot } from "./core/git.js";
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
                        [--templates|--no-templates]
  software-factory doctor [--json]
  software-factory sync [--check] [--dry-run] [--force] [--package-scripts]
  software-factory worktree create <issue-number> [slug] [prefix] [--json]
  software-factory worktree clean <issue-number>
  software-factory worktree create-pr <pr-number> [--json]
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

interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

const VALUE_FLAGS = new Set(["--cwd", "--verify-command"]);

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg : arg.slice(0, eq);
      if (VALUE_FLAGS.has(name)) {
        if (eq === -1) {
          const value = argv[++i];
          if (value === undefined) throw new Error(`missing value for ${name}`);
          flags[name] = value;
        } else {
          flags[name] = arg.slice(eq + 1);
        }
      } else {
        flags[name] = eq === -1 ? true : arg.slice(eq + 1);
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function bool(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true || flags[name] === "true";
}

const GLOBAL_FLAGS = new Set(["--cwd", "--help", "--version"]);

function assertAllowedFlags(
  flags: Record<string, string | boolean>,
  command: string,
  allowed: string[],
): void {
  const permitted = new Set([...GLOBAL_FLAGS, ...allowed]);
  for (const name of Object.keys(flags)) {
    if (!permitted.has(name)) {
      throw new Error(`unknown option for '${command}': ${name}`);
    }
  }
}

function assertNoConflictingFlags(
  flags: Record<string, string | boolean>,
  pairs: [string, string][],
): void {
  for (const [positive, negative] of pairs) {
    if (bool(flags, positive) && bool(flags, negative)) {
      throw new Error(`conflicting options: ${positive} and ${negative}`);
    }
  }
}

function assertNumericArgument(value: string, label: string): void {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`${label} must be a positive integer (got '${value}')`);
  }
}

async function main(): Promise<void> {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  if (bool(flags, "--version")) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  if (bool(flags, "--help") || positional.length === 0) {
    process.stdout.write(help());
    return;
  }

  const cwd = path.resolve(typeof flags["--cwd"] === "string" ? flags["--cwd"] : process.cwd());
  const projectCwd = getRepositoryRoot(cwd) ?? cwd;
  const [command, subcommand, ...rest] = positional;

  if (command === "init") {
    assertAllowedFlags(flags, "init", [
      "--yes",
      "--dry-run",
      "--force",
      "--verify-command",
      "--skip-package-scripts",
      "--install-git-hooks",
      "--no-install-git-hooks",
      "--templates",
      "--no-templates",
    ]);
    assertNoConflictingFlags(flags, [
      ["--install-git-hooks", "--no-install-git-hooks"],
      ["--templates", "--no-templates"],
    ]);
    const result = await initProject({
      cwd: projectCwd,
      yes: bool(flags, "--yes"),
      dryRun: bool(flags, "--dry-run"),
      force: bool(flags, "--force"),
      ...(typeof flags["--verify-command"] === "string"
        ? { verifyCommand: flags["--verify-command"] }
        : {}),
      skipPackageScripts: bool(flags, "--skip-package-scripts"),
      installGitHooks: bool(flags, "--install-git-hooks"),
      noInstallGitHooks: bool(flags, "--no-install-git-hooks"),
      templates: bool(flags, "--templates"),
      noTemplates: bool(flags, "--no-templates"),
    });
    if (result.conflicts.length > 0) {
      throw new Error(`sync conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}`);
    }
    process.stdout.write(`Initialized software-factory config: ${result.configPath}\n`);
    if (result.syncChanged.length > 0)
      process.stdout.write(
        `Changed files:\n${result.syncChanged.map((item) => `- ${item}`).join("\n")}\n`,
      );
    process.stdout.write(
      "Next: run `software-factory doctor` and `software-factory labels create` if labels are missing.\n",
    );
    return;
  }

  if (command === "doctor") {
    assertAllowedFlags(flags, "doctor", ["--json"]);
    const result = runDoctor(projectCwd);
    if (bool(flags, "--json")) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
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
    assertAllowedFlags(flags, "sync", ["--check", "--dry-run", "--force", "--package-scripts"]);
    const result = syncProject(projectCwd, {
      check: bool(flags, "--check"),
      dryRun: bool(flags, "--dry-run"),
      force: bool(flags, "--force"),
      packageScripts: bool(flags, "--package-scripts"),
    });
    for (const action of result.actions) process.stdout.write(`${action}\n`);
    if (result.conflicts.length > 0) {
      process.stderr.write(
        `conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (bool(flags, "--check") && result.changed.length > 0) process.exitCode = 1;
    return;
  }

  if (command === "worktree") {
    assertAllowedFlags(flags, "worktree", ["--json"]);
    const json = bool(flags, "--json");
    if (subcommand === "create" && rest[0]) {
      printWorktreeResult(createIssueWorktree(cwd, rest[0], rest[1], rest[2]), json);
      return;
    }
    if (subcommand === "clean" && rest[0]) {
      printWorktreeResult(cleanIssueWorktree(cwd, rest[0]), json);
      return;
    }
    if (subcommand === "create-pr" && rest[0]) {
      printWorktreeResult(createPrWorktree(cwd, rest[0]), json);
      return;
    }
    if (subcommand === "clean-pr" && rest[0]) {
      printWorktreeResult(cleanPrWorktree(cwd, rest[0]), json);
      return;
    }
    throw new Error("invalid worktree command; run software-factory --help");
  }

  if (command === "labels" && subcommand === "create") {
    assertAllowedFlags(flags, "labels", ["--dry-run"]);
    for (const action of createLabels(projectCwd, bool(flags, "--dry-run")))
      process.stdout.write(`${action}\n`);
    return;
  }

  if (command === "port" && (subcommand === "issue" || subcommand === "pr") && rest[0]) {
    assertAllowedFlags(flags, "port", []);
    assertNumericArgument(rest[0], "port number argument");
    process.stdout.write(`${resolveFactoryPort(subcommand, Number(rest[0]))}\n`);
    return;
  }

  if (command === "guard-exec") {
    assertAllowedFlags(flags, "guard-exec", []);
    await runGuardExecCli();
    return;
  }
  if (command === "session-start") {
    assertAllowedFlags(flags, "session-start", []);
    runSessionStartCli();
    return;
  }

  throw new Error(`unknown command: ${positional.join(" ")}\n\n${help()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
