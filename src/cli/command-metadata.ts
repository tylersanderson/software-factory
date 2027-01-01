import { auditCommand } from "./commands/audit.js";
import { configCommand } from "./commands/config.js";
import { contextCommand } from "./commands/context.js";
import { doctorCommand } from "./commands/doctor.js";
import { initCommand } from "./commands/init.js";
import { issueCommand } from "./commands/issue.js";
import { labelsCommand } from "./commands/labels.js";
import { portCommand } from "./commands/port.js";
import { prCommand } from "./commands/pr.js";
import { recoverCommand } from "./commands/recover.js";
import { skillCommand } from "./commands/skill.js";
import { syncCommand } from "./commands/sync.js";
import { uninstallCommand } from "./commands/uninstall.js";
import { workflowCommand } from "./commands/workflow.js";
import { worktreeCommand } from "./commands/worktree.js";

export interface SubcommandMetadata {
  /** Flags accepted by this subcommand (global flags are always accepted). */
  flags: string[];
  /** Flags accepted per nested action, for subcommands with a third positional level. */
  nested?: Record<string, string[]>;
}

export interface CommandMetadata {
  name: string;
  /** Full help block; its first line is also the command's summary in top-level help. */
  help: string;
  /** Accepted flags for commands without subcommands. */
  flags?: string[];
  subcommands?: Record<string, SubcommandMetadata>;
  /** Machine-JSON routing: "always" or the subcommands whose errors are emitted as JSON under --json. */
  json?: "always" | string[];
}

/** Registration order is the order of top-level help output. */
export const COMMANDS: readonly CommandMetadata[] = [
  initCommand,
  doctorCommand,
  syncCommand,
  uninstallCommand,
  recoverCommand,
  worktreeCommand,
  issueCommand,
  prCommand,
  labelsCommand,
  portCommand,
  configCommand,
  contextCommand,
  skillCommand,
  auditCommand,
  workflowCommand,
];

const COMMANDS_BY_NAME = new Map(COMMANDS.map((command) => [command.name, command]));

export function findCommand(name: string | undefined): CommandMetadata | undefined {
  return name === undefined ? undefined : COMMANDS_BY_NAME.get(name);
}

export function commandHelp(name: string | undefined): string | undefined {
  return findCommand(name)?.help;
}

export function commandFlags(name: string): string[] {
  return findCommand(name)?.flags ?? [];
}

export function subcommandFlags(
  name: string,
  subcommand: string | undefined,
): string[] | undefined {
  const table = findCommand(name)?.subcommands;
  return subcommand !== undefined && table && Object.hasOwn(table, subcommand)
    ? table[subcommand]!.flags
    : undefined;
}

export function nestedFlags(name: string, subcommand: string, action: string): string[] {
  return findCommand(name)?.subcommands?.[subcommand]?.nested?.[action] ?? [];
}

export function isJsonMode(
  name: string | undefined,
  subcommand: string | undefined,
  nested: string | undefined,
): boolean {
  const command = findCommand(name);
  if (!command?.json) return false;
  if (command.json === "always") return true;
  if (subcommand === undefined) return false;
  if (command.json.includes(subcommand)) return true;
  const actions = command.subcommands?.[subcommand]?.nested;
  return actions !== undefined && nested !== undefined && Object.hasOwn(actions, nested);
}
