import type { CommandMetadata } from "../command-metadata.js";

export const syncCommand: CommandMetadata = {
  name: "sync",
  help: `sfactory sync [--check] [--dry-run] [--force] [--package-scripts] [--fix-schema] [--json]

Install or update factory-managed files. --package-scripts manages the
"factory": "sfactory" script alias only for declared local dependencies.`,
  flags: ["check", "dry-run", "force", "package-scripts", "fix-schema", "json"],
  json: "always",
};
