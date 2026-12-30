import type { CommandMetadata } from "../command-metadata.js";

export const portCommand: CommandMetadata = {
  name: "port",
  help: `sfactory port issue <number> [--json]
  sfactory port pr <number> [--json]

Print the deterministic factory port for an issue or PR number.`,
  subcommands: {
    issue: { flags: ["json"] },
    pr: { flags: ["json"] },
  },
  json: ["issue", "pr"],
};
