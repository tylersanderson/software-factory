import type { CommandMetadata } from "../command-metadata.js";

export const recoverCommand: CommandMetadata = {
  name: "recover",
  help: `sfactory recover [--force] [--json]

Inspect and recover from an interrupted sync/init/uninstall operation.`,
  flags: ["force", "json"],
  json: "always",
};
