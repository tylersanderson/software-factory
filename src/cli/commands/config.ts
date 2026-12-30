import type { CommandMetadata } from "../command-metadata.js";

export const configCommand: CommandMetadata = {
  name: "config",
  help: `sfactory config show [--json]

Print the effective resolved configuration, including default expansion, active
agent integration targets, CLI invocation prefix, and any gitignored local
override keys from .factory/config.local.json.`,
  subcommands: {
    show: { flags: ["json"] },
  },
  json: ["show"],
};
