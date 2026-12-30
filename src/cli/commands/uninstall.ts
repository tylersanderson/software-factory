import type { CommandMetadata } from "../command-metadata.js";

export const uninstallCommand: CommandMetadata = {
  name: "uninstall",
  help: `sfactory uninstall [--dry-run] [--force] [--include-config] [--json]

Remove factory-managed files. Config is preserved unless --include-config is
passed (the config is backed up before removal).`,
  flags: ["dry-run", "force", "include-config", "json"],
  json: "always",
};
