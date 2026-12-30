#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { initProject, type InitResult } from "./cli/init.js";
import { runDoctor, formatDoctorReport, type DoctorWorkflow } from "./cli/doctor.js";
import { checkLabels, createLabels, syncLabels } from "./cli/labels.js";
import {
  printWorktreeList,
  printWorktreePrune,
  printWorktreeRepair,
  printWorktreeResult,
  printWorktreeStatus,
} from "./cli/worktree-output.js";
import {
  configPathFor,
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_REF,
  loadConfig,
} from "./core/config.js";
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
  overlapIssueCli,
  inspectPrCli,
  listIssuesCli,
  listPrApprovalsCli,
  markIssueReadyCli,
  prunePrApprovalsCli,
  recordPrReviewCli,
  revokePrApprovalsCli,
  transitionIssueCli,
  verifyIssueWorktreeCli,
  verifyPrCli,
} from "./cli/security-commands.js";
import { readOperationJournal } from "./sync/journal.js";
import { printContextCommand, printSkillCommand } from "./cli/context-commands.js";
import { probeConfiguredHooks } from "./cli/hook-probes.js";
import { showConfigCli } from "./cli/config-commands.js";
import { fixConfigSchemaReference } from "./cli/schema-maintenance.js";
import { isInstalledSchemaReference, linkedSchemaRefFor } from "./cli/schema-resolution.js";
import { isRecord } from "./core/json-util.js";
import { inferCliPrefix } from "./core/cli-invocation.js";
import { watchPrCli } from "./cli/pr-watch-command.js";
import { mergeReadinessPrCli } from "./cli/pr-merge-readiness-command.js";
import { parsePrMachineDetail } from "./cli/machine-detail.js";
import { installCliOutputErrorHandlers } from "./cli/output-errors.js";

installCliOutputErrorHandlers();

const COMMAND_HELP: Record<string, string> = {
  init: `sfactory init [--yes] [--dry-run] [--force] [--json] [--verify-command <command>]
                        [--skip-package-scripts] [--install-git-hooks|--no-install-git-hooks]
                        [--templates|--no-templates] [--copy-config|--no-copy-config]
                        [--setup-commands|--no-setup-commands] [--agents <targets>]
                        [--agent-hooks|--no-agent-hooks] [--agent-skills|--no-agent-skills]
                        [--agent-instructions|--no-agent-instructions]
                        [--remote <name>] [--no-fetch] [--advanced]
                        [--install-mode <linked|vendored>]

Initialize sfactory in the current repository. Interactive by default;
--yes accepts detected defaults.

Core options:
  --yes                     accept detected defaults without prompting
  --dry-run                 preview the initialization without writing files
  --force                   back up and replace an existing factory config
  --json                    emit machine-readable output (requires --yes)
  --verify-command <cmd>    set the canonical verification command

Agent integration:
  --agents <targets>        comma-separated agent targets, or none
  --agent-hooks / --no-agent-hooks
  --agent-skills / --no-agent-skills
  --agent-instructions / --no-agent-instructions

Worktree setup:
  --copy-config / --no-copy-config
  --setup-commands / --no-setup-commands
  --templates / --no-templates

Mode & advanced:
  --install-mode <linked|vendored>
  --install-git-hooks / --no-install-git-hooks
  --skip-package-scripts
  --remote <name>           choose the git remote used for GitHub operations
  --no-fetch                disable remote fetching in generated workflows
  --advanced                prompt for isolation, hooks, and hardening options

linked mode resolves runtime, skills, schema, and context from the installed
sfactory package so npm install delivers updates; vendored copies them into the
repository (the default for non-Node projects and global/npx usage).`,
  doctor: `sfactory doctor [--json] [--workflow <issue|pr-triage>]

Audit environment, configuration, managed files, security posture, and GitHub
readiness. Warnings do not fail unscoped doctor but can block parts of the
workflow. --workflow adds an opt-in repository-level readiness verdict for
issue implementation or isolated PR triage; workflow blockers fail the command.`,
  sync: `sfactory sync [--check] [--dry-run] [--force] [--package-scripts] [--fix-schema] [--json]

Install or update factory-managed files. --package-scripts manages the
"factory": "sfactory" script alias only for declared local dependencies.`,
  uninstall: `sfactory uninstall [--dry-run] [--force] [--include-config] [--json]

Remove factory-managed files. Config is preserved unless --include-config is
passed (the config is backed up before removal).`,
  recover: `sfactory recover [--force] [--json]

Inspect and recover from an interrupted sync/init/uninstall operation.`,
  worktree: `sfactory worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
  sfactory worktree create --pr <pr-number> [--json] [--no-fetch]
  sfactory worktree clean <issue-number> [--dry-run] [--force] [--if-exists] [--delete-branch] [--json]
  sfactory worktree clean --pr <pr-number> [--dry-run] [--force] [--if-exists] [--json]
  sfactory worktree status <issue-number> [--pr] [--json]
  sfactory worktree repair <issue-number> [--pr] [--json]
  sfactory worktree list [--json]
  sfactory worktree verify <issue-number> [--json]
  sfactory worktree prune [--json]

Create, inspect, repair, verify, and clean factory issue and PR worktrees.
In strict lifecycle mode, claim the issue before creating its worktree: run
'sfactory issue transition <issue-number> --to factory:in-progress --claim fresh'
(or --claim resume / --claim takeover as appropriate) first.
Pass --pr to target PR worktrees instead of issue worktrees. Issue-only flags
(--reuse-branch, --delete-branch) are rejected together with --pr.

--no-fetch skips only the git fetch for the base ref; it does not skip the
issue metadata, strict lifecycle validation, or ownership checks required in
strict mode. Explicit slug and prefix values are branch-naming inputs, not
authorization or readiness evidence. Offline issue worktree creation without
GitHub metadata requires a repository deliberately configured for advisory
lifecycle mode. For strict mode, use the supported GitHub-backed issue
workflow; do not weaken lifecycle policy to get past a validation error.`,
  issue: `sfactory issue inspect <issue-number> [--json] [--view <compact|full>]
  sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]
  sfactory issue overlap <issue-number> [--json]
  sfactory issue mark-ready <issue-number>
  sfactory issue transition <issue-number> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]

Inspect and drive the issue lifecycle. mark-ready is the only way to apply or
renew factory:ready approval and is interactive by design; it records a
server-visible digest binding for the exact issue title/body. For an in-review
issue it renews only the binding and leaves lifecycle/implementation eligibility
unchanged. transition may move an issue to factory:draft, factory:in-progress,
factory:in-review, or factory:needs-human. Moving to factory:in-progress
requires explicit --claim fresh, resume, or takeover. Machine inspection is
compact by default and omits issue.body; use --json --view full when the exact
approved body is required for implementation or review. inspect also reports
optional structured acceptance-criteria entries or warnings as advisory metadata;
verification labels are never executed automatically.`,
  pr: `sfactory pr inspect <pr-number> [--json] [--detail <full|compact>]
  sfactory pr record-review --issue <issue-number> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]
  sfactory pr approve <pr-number>
  sfactory pr verify <pr-number> [--json]
  sfactory pr watch <pr-number> [--json] [--detail <full|compact>] [--timeout-seconds <n>] [--interval-seconds <n>]
  sfactory pr merge-readiness <pr-number> [--json]
  sfactory pr exec <pr-number> --command <command> [--json]
  sfactory pr apply-risk-label <pr-number> [--json]
  sfactory pr approvals list [--json]
  sfactory pr approvals revoke <pr-number> [--json]
  sfactory pr approvals prune [--dry-run] [--include-malformed] [--json]

Inspect, review-evidence, approve, and verify pull requests. record-review writes
agent-generated independent-review workflow evidence outside .factory/approvals;
it is not approval or merge eligibility. approve is interactive and writes a
local approval artifact; approvals list/revoke/prune manage those artifacts.
merge-readiness is a read-only summary, not a merge instruction.`,
  labels: `sfactory labels create [--dry-run] [--json]
  sfactory labels check [--json] [--include-type-labels]
  sfactory labels sync [--dry-run] [--json] [--include-type-labels]

Manage the factory label set on GitHub. create only adds missing labels;
check reports missing or drifted labels; sync creates missing labels and
repairs drifted colors/descriptions.`,
  port: `sfactory port issue <number> [--json]
  sfactory port pr <number> [--json]

Print the deterministic factory port for an issue or PR number.`,
  config: `sfactory config show [--json]

Print the effective resolved configuration, including default expansion, active
agent integration targets, CLI invocation prefix, and any gitignored local
override keys from .factory/config.local.json.`,
  context: `sfactory context [--json] [--section <section-id>]

Print the project operating contract rendered live from .factory/config.json:
CLI invocation prefix, verification gate, GitHub repository selector, security
posture, high-risk paths, and workflow invocations. In linked install mode this
is the canonical always-up-to-date replacement for .factory/context.md.

--section retrieves one deterministic section (core-rules, commands,
security-posture, agent-targets, verification-guidance, project-documentation,
high-risk-paths, labels, maintenance, or review). With --json, full output also
exposes a structured sections object; selective output uses the
sfactory.context-section envelope.`,
  skill: `sfactory skill <name>
  sfactory skill list [--json]

Print the authoritative prompt for a factory skill (factory-spec, factory-run,
factory-triage, factory-ci-repair, factory-conflict-repair, factory-review) from the installed sfactory package. Linked-mode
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
  issue: { type: "string" },
  head: { type: "string" },
  "merge-base": { type: "string" },
  kind: { type: "string" },
  "first-parent": { type: "string" },
  upstream: { type: "string" },
  "feature-head": { type: "string" },
  "feature-merge-base": { type: "string" },
  "standards-findings": { type: "string" },
  "spec-findings": { type: "string" },
  to: { type: "string" },
  claim: { type: "string" },
  state: { type: "string" },
  limit: { type: "string" },
  view: { type: "string" },
  advanced: { type: "boolean" },
  "include-malformed": { type: "boolean" },
  "include-type-labels": { type: "boolean" },
  "fix-schema": { type: "boolean" },
  "timeout-seconds": { type: "string" },
  "interval-seconds": { type: "string" },
  workflow: { type: "string" },
  detail: { type: "string" },
  section: { type: "string" },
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
  const cliPrefix = inferCliPrefix(projectCwd);
  const notes = result.actions
    .filter((action) => action.startsWith("note: "))
    .map((action) => action.slice("note: ".length));
  const printNotes = () => {
    if (notes.length > 0) {
      process.stdout.write(`Notes:\n${notes.map((note) => `- ${note}`).join("\n")}\n`);
    }
  };
  if (result.dryRun) {
    process.stdout.write(`Dry run: would initialize sfactory config: ${result.configPath}\n`);
    process.stdout.write("No files or git configuration were changed.\n");
    if (result.syncChanged.length > 0) {
      process.stdout.write(
        `Would change files:\n${result.syncChanged.map((item) => `- ${item}`).join("\n")}\n`,
      );
    }
    printNotes();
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
  printNotes();

  if (!result.config.verifyCommand) {
    process.stdout.write(
      `Action required: set "verifyCommand" in .factory/config.json (or rerun with --force --verify-command "...") and run ${cliPrefix} doctor.\n`,
    );
  }
  const doctor = runDoctor(projectCwd);
  const gaps = doctor.checks.filter((check) => !check.ok);
  if (gaps.length > 0) {
    process.stdout.write("Readiness gaps:\n");
    for (const check of gaps) {
      process.stdout.write(`- ${check.level} ${check.name}: ${check.detail}\n`);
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
    nextSteps.push(`configure the GitHub remote/gh access and run \`${cliPrefix} labels create\``);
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
  clean: ["json", "dry-run", "force", "if-exists", "pr", "delete-branch"],
  status: ["json", "pr"],
  repair: ["json", "pr"],
  list: ["json"],
  verify: ["json"],
  prune: ["json"],
};

const ISSUE_SUBCOMMAND_FLAGS: Record<string, string[]> = {
  inspect: ["json", "view"],
  list: ["json", "state", "limit"],
  "mark-ready": [],
  overlap: ["json"],
  transition: ["json", "to", "claim"],
};

const PR_SUBCOMMAND_FLAGS: Record<string, string[]> = {
  inspect: ["json", "detail"],
  "record-review": [
    "json",
    "issue",
    "head",
    "merge-base",
    "kind",
    "first-parent",
    "upstream",
    "feature-head",
    "feature-merge-base",
    "standards-findings",
    "spec-findings",
  ],
  approve: [],
  verify: ["json"],
  watch: ["json", "detail", "timeout-seconds", "interval-seconds"],
  "merge-readiness": ["json"],
  exec: ["json", "command"],
  "apply-risk-label": ["json"],
  approvals: ["json", "dry-run", "include-malformed"],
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

function configSchemaReferenceWarning(projectRoot: string): string | undefined {
  const configPath = configPathFor(projectRoot);
  if (!existsSync(configPath)) return undefined;
  try {
    const config = loadConfig(projectRoot);
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    if (!isRecord(parsed)) return undefined;
    const expected =
      config.installMode === "linked" ? linkedSchemaRefFor(projectRoot) : FACTORY_CONFIG_SCHEMA_REF;
    if (parsed.$schema === expected) return undefined;
    const factoryOwnedReference =
      parsed.$schema === FACTORY_CONFIG_SCHEMA_REF ||
      parsed.$schema === FACTORY_CONFIG_LINKED_SCHEMA_REF ||
      isInstalledSchemaReference(parsed.$schema);
    if (!factoryOwnedReference) return undefined;
    return `schema warning: .factory/config.json $schema is ${JSON.stringify(parsed.$schema)} but ${config.installMode} mode expects "${expected}"; run '${inferCliPrefix(projectRoot)} sync --fix-schema' to update it`;
  } catch {
    return undefined;
  }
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
      "json",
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
    if (bool(values, "json") && !bool(values, "yes")) {
      throw new FactoryError(
        "CLI_USAGE",
        "init --json requires --yes because interactive prompts cannot be represented as automation output",
      );
    }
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
    if (result.conflicts.length > 0 && !bool(values, "json")) {
      throw new FactoryError(
        "SYNC_CONFLICT",
        `sync conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}`,
      );
    }
    if (bool(values, "json")) {
      const doctor =
        result.dryRun || result.conflicts.length > 0 ? undefined : runDoctor(projectCwd);
      const readinessGaps = doctor
        ? doctor.checks
            .filter((check) => !check.ok)
            .map((check) => ({
              name: check.name,
              level: check.level,
              detail: check.detail,
              required: check.required,
            }))
        : result.config.verifyCommand
          ? []
          : [
              {
                name: "verify command",
                level: "fail",
                detail: "verifyCommand is not configured in the planned config",
                required: true,
              },
            ];
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.init`,
            dryRun: result.dryRun,
            installMode: result.config.installMode,
            configPath: result.configPath,
            changed: result.syncChanged,
            conflicts: result.conflicts,
            actions: result.actions,
            readinessGaps,
          },
          null,
          2,
        )}
`,
      );
    } else {
      printInitResult(result, projectCwd);
    }
    if (result.conflicts.length > 0) process.exitCode = 1;
    return;
  }

  if (command === "doctor") {
    assertNoUnexpectedPositionals("doctor", [subcommand, ...rest]);
    assertAllowedFlags(values, "doctor", ["json", "workflow"]);
    const workflowValue = stringFlag(values, "workflow");
    let workflow: DoctorWorkflow | undefined;
    if (workflowValue !== undefined) {
      if (workflowValue !== "issue" && workflowValue !== "pr-triage") {
        throw new FactoryError(
          "CLI_USAGE",
          `invalid doctor workflow: ${workflowValue}; expected issue|pr-triage`,
        );
      }
      workflow = workflowValue;
    }
    const result = runDoctor(projectCwd, {}, workflow ? { workflow } : {});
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
    assertAllowedFlags(values, "sync", [
      "check",
      "dry-run",
      "force",
      "package-scripts",
      "fix-schema",
      "json",
    ]);
    const checkMode = bool(values, "check");
    const dryRun = bool(values, "dry-run");
    const result = syncProject(projectCwd, {
      check: checkMode,
      dryRun,
      force: bool(values, "force"),
      packageScripts: bool(values, "package-scripts"),
    });
    let schemaFix: { changed: boolean; schemaRef: string; backupPath?: string } | undefined;
    if (bool(values, "fix-schema") && result.conflicts.length === 0) {
      schemaFix = fixConfigSchemaReference(projectCwd, { dryRun: checkMode || dryRun });
      if (schemaFix.changed) {
        result.actions.push(
          `${checkMode || dryRun ? "would update" : "update"} .factory/config.json $schema to ${schemaFix.schemaRef}`,
        );
      }
    }
    const schemaWarning = bool(values, "fix-schema")
      ? undefined
      : configSchemaReferenceWarning(projectCwd);

    // Post-sync verification: a mutating sync is the one command users run
    // after upgrades, so surface broken hook wiring immediately instead of
    // requiring a separate doctor pass.
    let probes: ReturnType<typeof probeConfiguredHooks> = [];
    if (!checkMode && !dryRun && result.conflicts.length === 0) {
      try {
        probes = probeConfiguredHooks(projectCwd, loadConfig(projectCwd));
      } catch {
        // Config unreadable or no hook targets: doctor remains the audit path.
      }
    }

    const failed = probes.filter((probe) => probe.required && !probe.ok);
    if (failed.length > 0 && bool(values, "json")) {
      throw new FactoryError(
        "COMMAND_FAILED",
        `post-sync hook verification failed:\n${failed
          .map((probe) => `- ${probe.target} (${probe.kind}): ${probe.detail}`)
          .join("\n")}`,
      );
    }

    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.sync`,
            check: checkMode,
            dryRun,
            changed: result.changed,
            conflicts: result.conflicts,
            actions: result.actions,
            probes,
            ...(schemaFix ? { schemaFix } : {}),
            ...(schemaWarning ? { schemaWarning } : {}),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      for (const action of result.actions) process.stdout.write(`${action}\n`);
      if (schemaWarning) process.stdout.write(`${schemaWarning}\n`);
    }
    if (result.conflicts.length > 0) {
      if (!bool(values, "json")) {
        process.stderr.write(
          `[SYNC_CONFLICT] conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
        );
      }
      process.exitCode = 1;
      return;
    }
    if (checkMode && (result.changed.length > 0 || schemaFix?.changed === true)) {
      process.exitCode = 1;
    }
    if (failed.length > 0) {
      process.stderr.write(
        `post-sync hook verification failed:\n${failed
          .map((probe) => `- ${probe.target} (${probe.kind}): ${probe.detail}`)
          .join("\n")}\n`,
      );
      process.stderr.write(
        `ensure the sfactory hook runtime can be resolved (for linked installs, run npm install if the package is missing), then ${inferCliPrefix(projectCwd)} doctor for a full audit\n`,
      );
      process.exitCode = 1;
    }
    return;
  }

  if (command === "uninstall") {
    assertNoUnexpectedPositionals("uninstall", [subcommand, ...rest]);
    assertAllowedFlags(values, "uninstall", ["dry-run", "force", "include-config", "json"]);
    const result = uninstallProject(projectCwd, {
      dryRun: bool(values, "dry-run"),
      force: bool(values, "force"),
      includeConfig: bool(values, "include-config"),
    });
    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.uninstall`,
            dryRun: bool(values, "dry-run"),
            keepConfig: !bool(values, "include-config"),
            changed: result.changed,
            conflicts: result.conflicts,
            actions: result.actions,
          },
          null,
          2,
        )}\n`,
      );
    } else {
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
    }
    if (result.conflicts.length > 0) {
      if (!bool(values, "json")) {
        process.stderr.write(
          `[SYNC_CONFLICT] conflicts:\n${result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
        );
      }
      process.exitCode = 1;
    }
    return;
  }

  if (command === "recover") {
    assertNoUnexpectedPositionals("recover", [subcommand, ...rest]);
    assertAllowedFlags(values, "recover", ["force", "json"]);
    const recovery = recoverProject(projectCwd, { force: bool(values, "force") });
    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.recover`,
            dryRun: false,
            force: bool(values, "force"),
            status: recovery.status,
            message: recovery.message,
            actions: recovery.result?.actions ?? [],
            warnings: [],
            ...(recovery.result
              ? { changed: recovery.result.changed, conflicts: recovery.result.conflicts }
              : {}),
            ...(recovery.journal
              ? {
                  journal: {
                    operation: recovery.journal.operation,
                    startedAt: recovery.journal.startedAt,
                    pid: recovery.journal.pid,
                  },
                }
              : {}),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(`${recovery.message}\n`);
      if (recovery.journal) {
        process.stdout.write(
          `Recorded operation: ${recovery.journal.operation} at ${recovery.journal.startedAt} (pid ${recovery.journal.pid})\n`,
        );
      }
      if (recovery.result) {
        for (const action of recovery.result.actions) process.stdout.write(`${action}\n`);
      }
    }
    if (recovery.result && recovery.result.conflicts.length > 0) {
      if (!bool(values, "json")) {
        process.stderr.write(
          `[SYNC_CONFLICT] conflicts:\n${recovery.result.conflicts.map((item) => `- ${item}`).join("\n")}\n`,
        );
      }
      process.exitCode = 1;
      return;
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
              dryRun: bool(values, "dry-run"),
            })
          : cleanIssueWorktree(cwd, rest[0], {
              force: bool(values, "force"),
              ifExists: bool(values, "if-exists"),
              deleteBranch: bool(values, "delete-branch"),
              dryRun: bool(values, "dry-run"),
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
      const view = stringFlag(values, "view") ?? "compact";
      if (view !== "compact" && view !== "full") {
        throw new FactoryError(
          "CLI_USAGE",
          `invalid --view value '${view}'; expected compact or full`,
        );
      }
      if (stringFlag(values, "view") !== undefined && !bool(values, "json")) {
        throw new FactoryError(
          "CLI_USAGE",
          "--view selects machine JSON output and requires --json",
        );
      }
      inspectIssueCli(cwd, rest[0], bool(values, "json"), view);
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
    if (subcommand === "overlap" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      overlapIssueCli(cwd, rest[0], bool(values, "json"));
      return;
    }
    if (subcommand === "mark-ready" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      await markIssueReadyCli(cwd, rest[0]);
      return;
    }
    if (subcommand === "transition" && rest[0]) {
      assertNoUnexpectedPositionals("issue", rest.slice(1));
      transitionIssueCli(cwd, rest[0], stringFlag(values, "to"), bool(values, "json"), values);
      return;
    }
    throw new FactoryError("CLI_USAGE", `invalid issue command\n\n${COMMAND_HELP.issue}`);
  }

  if (command === "pr") {
    assertSubcommandFlags(values, "pr", PR_SUBCOMMAND_FLAGS, subcommand, COMMAND_HELP.pr!);
    if (subcommand === "inspect" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      inspectPrCli(
        cwd,
        rest[0],
        bool(values, "json"),
        stringFlag(values, "detail") === undefined
          ? undefined
          : parsePrMachineDetail(stringFlag(values, "detail")),
      );
      return;
    }
    if (subcommand === "record-review") {
      assertNoUnexpectedPositionals("pr", rest);
      recordPrReviewCli(
        cwd,
        {
          issue: stringFlag(values, "issue"),
          head: stringFlag(values, "head"),
          mergeBase: stringFlag(values, "merge-base"),
          kind: stringFlag(values, "kind"),
          firstParent: stringFlag(values, "first-parent"),
          upstream: stringFlag(values, "upstream"),
          featureHead: stringFlag(values, "feature-head"),
          featureMergeBase: stringFlag(values, "feature-merge-base"),
          standardsFindings: stringFlag(values, "standards-findings"),
          specFindings: stringFlag(values, "spec-findings"),
        },
        bool(values, "json"),
      );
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
    if (subcommand === "watch" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      await watchPrCli(cwd, rest[0], {
        json: bool(values, "json"),
        ...(stringFlag(values, "detail") === undefined
          ? {}
          : { detail: parsePrMachineDetail(stringFlag(values, "detail")) }),
        ...(stringFlag(values, "timeout-seconds") !== undefined
          ? { timeoutSeconds: stringFlag(values, "timeout-seconds") }
          : {}),
        ...(stringFlag(values, "interval-seconds") !== undefined
          ? { intervalSeconds: stringFlag(values, "interval-seconds") }
          : {}),
      });
      return;
    }
    if (subcommand === "merge-readiness" && rest[0]) {
      assertNoUnexpectedPositionals("pr", rest.slice(1));
      mergeReadinessPrCli(cwd, rest[0], bool(values, "json"));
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
        assertAllowedFlags(values, "pr approvals list", ["json"]);
        assertNoUnexpectedPositionals("pr", rest.slice(1));
        listPrApprovalsCli(cwd, bool(values, "json"));
        return;
      }
      if (action === "revoke" && rest[1]) {
        assertAllowedFlags(values, "pr approvals revoke", ["json"]);
        assertNoUnexpectedPositionals("pr", rest.slice(2));
        revokePrApprovalsCli(cwd, rest[1], bool(values, "json"));
        return;
      }
      if (action === "prune") {
        assertAllowedFlags(values, "pr approvals prune", ["json", "dry-run", "include-malformed"]);
        assertNoUnexpectedPositionals("pr", rest.slice(1));
        prunePrApprovalsCli(cwd, {
          dryRun: bool(values, "dry-run"),
          includeMalformed: bool(values, "include-malformed"),
          json: bool(values, "json"),
        });
        return;
      }
      throw new FactoryError("CLI_USAGE", `invalid pr approvals command\n\n${COMMAND_HELP.pr}`);
    }
    throw new FactoryError("CLI_USAGE", `invalid pr command\n\n${COMMAND_HELP.pr}`);
  }

  if (command === "labels") {
    assertNoUnexpectedPositionals("labels", rest);
    if (subcommand === "create") {
      assertAllowedFlags(values, "labels create", ["dry-run", "json"]);
      const actions = createLabels(projectCwd, bool(values, "dry-run"));
      if (bool(values, "json")) {
        process.stdout.write(
          `${JSON.stringify(
            {
              schemaVersion: 1,
              type: `${JSON_TYPE_PREFIX}.labels-create`,
              dryRun: bool(values, "dry-run"),
              actions,
            },
            null,
            2,
          )}\n`,
        );
      } else {
        for (const action of actions) process.stdout.write(`${action}\n`);
      }
      return;
    }
    if (subcommand === "check") {
      assertAllowedFlags(values, "labels check", ["json", "include-type-labels"]);
      const result = checkLabels(projectCwd, {
        includeTypeLabels: bool(values, "include-type-labels"),
      });
      if (result.error) {
        throw new FactoryError("GITHUB_API_ERROR", result.error);
      }
      if (bool(values, "json")) {
        process.stdout.write(
          `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.labels-check`, ...result }, null, 2)}\n`,
        );
      } else {
        for (const label of result.labels) {
          process.stdout.write(
            `${label.state === "present" ? "ok" : label.state} ${label.name}${label.state === "drifted" ? ` (color/description drift)` : ""}\n`,
          );
        }
        process.stdout.write(
          result.ok
            ? bool(values, "include-type-labels")
              ? "All factory labels exist with matching colors and descriptions.\n"
              : "All factory labels exist; lifecycle and risk labels match factory colors and descriptions.\n"
            : `Run \`${inferCliPrefix(projectCwd)} labels sync\` to create missing labels and repair enforced drift.\n`,
        );
      }
      if (!result.ok) process.exitCode = 1;
      return;
    }
    if (subcommand === "sync") {
      assertAllowedFlags(values, "labels sync", ["dry-run", "json", "include-type-labels"]);
      const result = syncLabels(projectCwd, bool(values, "dry-run"), {
        includeTypeLabels: bool(values, "include-type-labels"),
      });
      if (result.error) {
        throw new FactoryError("GITHUB_API_ERROR", result.error);
      }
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
    assertAllowedFlags(values, "port", ["json"]);
    const number = parsePositiveInteger(rest[0], "port number argument");
    const config = loadConfig(projectCwd);
    const port = resolveFactoryPort(subcommand, number, config.ports);
    if (bool(values, "json")) {
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.port`,
            kind: subcommand,
            number,
            port,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(`${port}\n`);
    }
    return;
  }

  if (command === "config") {
    if (subcommand !== "show") {
      throw new FactoryError("CLI_USAGE", `invalid config command\n\n${COMMAND_HELP.config}`);
    }
    assertNoUnexpectedPositionals("config", rest);
    assertAllowedFlags(values, "config show", ["json"]);
    showConfigCli(projectCwd, bool(values, "json"));
    return;
  }

  if (command === "context") {
    assertNoUnexpectedPositionals("context", [subcommand, ...rest]);
    assertAllowedFlags(values, "context", ["json", "section"]);
    printContextCommand(
      primaryCheckoutRoot(projectCwd),
      bool(values, "json"),
      stringFlag(values, "section"),
    );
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

const VALUE_OPTIONS = new Set([
  "cwd",
  "verify-command",
  "agents",
  "remote",
  "install-mode",
  "command",
  "to",
  "state",
  "limit",
  "timeout-seconds",
  "interval-seconds",
  "detail",
  "section",
  "view",
]);

function positionalInvocationTokens(argv: string[]): string[] {
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (token.startsWith("--")) {
      const name = token.slice(2).split("=", 1)[0]!;
      if (VALUE_OPTIONS.has(name) && !token.includes("=")) index += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    positional.push(token);
  }
  return positional;
}

function jsonModeActive(argv: string[]): boolean {
  if (!argv.includes("--json")) return false;
  const [command, subcommand, nested] = positionalInvocationTokens(argv);
  if (
    command === "init" ||
    command === "doctor" ||
    command === "sync" ||
    command === "uninstall" ||
    command === "recover" ||
    command === "worktree" ||
    command === "context"
  ) {
    return true;
  }
  if (command === "config") return subcommand === "show";
  if (command === "issue")
    return ["inspect", "list", "overlap", "transition"].includes(subcommand ?? "");
  if (command === "labels") return ["create", "check", "sync"].includes(subcommand ?? "");
  if (command === "port") return ["issue", "pr"].includes(subcommand ?? "");
  if (command === "skill") return subcommand === "list";
  if (command === "pr") {
    if (
      ["inspect", "verify", "watch", "merge-readiness", "exec", "apply-risk-label"].includes(
        subcommand ?? "",
      )
    )
      return true;
    return subcommand === "approvals" && ["list", "revoke", "prune"].includes(nested ?? "");
  }
  return false;
}

main().catch((error: unknown) => {
  const code = factoryErrorCode(error);
  const argv = process.argv.slice(2);
  const cwdIndex = argv.indexOf("--cwd");
  const cwdEquals = argv.find((token) => token.startsWith("--cwd="));
  const cwdValue =
    cwdIndex >= 0 && argv[cwdIndex + 1]
      ? argv[cwdIndex + 1]!
      : cwdEquals
        ? cwdEquals.slice("--cwd=".length)
        : process.cwd();
  const cwd = path.resolve(cwdValue);
  const projectCwd = getRepositoryRoot(cwd) ?? cwd;
  const recoveryRequired = hasRecordedOperation(projectCwd) || code === "RECOVERY_REQUIRED";
  const message = sanitizeProcessOutput(error instanceof Error ? error.message : String(error));
  if (jsonModeActive(argv)) {
    process.stderr.write(
      `${JSON.stringify({
        schemaVersion: 1,
        type: `${JSON_TYPE_PREFIX}.error`,
        code: code ?? "COMMAND_FAILED",
        message,
        recoveryRequired,
      })}\n`,
    );
  } else {
    process.stderr.write(`error: ${code ? `[${code}] ` : ""}${message}\n`);
    if (recoveryRequired) {
      process.stderr.write(
        `recovery: an interrupted factory operation is recorded; run \`${inferCliPrefix(projectCwd)} recover\` for recovery instructions\n`,
      );
    }
  }
  process.exitCode = 1;
});
