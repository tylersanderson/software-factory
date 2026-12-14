#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initProject } from "./cli/init.js";
import { runDoctor } from "./cli/doctor.js";
import { createLabels } from "./cli/labels.js";
import { printWorktreeResult } from "./cli/worktree.js";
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

function packageVersion(): string {
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    return (
      (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version?: string })
        .version ?? "0.0.0"
    );
  } catch {
    return "0.0.0";
  }
}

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

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  const valueFlags = new Set(["--cwd", "--verify-command"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg : arg.slice(0, eq);
      if (valueFlags.has(name)) {
        flags[name] = eq === -1 ? (argv[++i] ?? "") : arg.slice(eq + 1);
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
  const [command, subcommand, ...rest] = positional;

  if (command === "init") {
    const result = await initProject({
      cwd,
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
    const result = runDoctor(cwd);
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
    const result = syncProject(cwd, {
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
    for (const action of createLabels(cwd, bool(flags, "--dry-run")))
      process.stdout.write(`${action}\n`);
    return;
  }

  if (command === "port" && (subcommand === "issue" || subcommand === "pr") && rest[0]) {
    process.stdout.write(`${resolveFactoryPort(subcommand, Number(rest[0]))}\n`);
    return;
  }

  if (command === "guard-exec") {
    await runGuardExecCli();
    return;
  }
  if (command === "session-start") {
    runSessionStartCli();
    return;
  }

  throw new Error(`unknown command: ${positional.join(" ")}\n\n${help()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
