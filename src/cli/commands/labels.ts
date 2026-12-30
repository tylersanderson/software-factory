import type { CommandMetadata } from "../command-metadata.js";

export const labelsCommand: CommandMetadata = {
  name: "labels",
  help: `sfactory labels create [--dry-run] [--json]
  sfactory labels check [--json] [--include-type-labels]
  sfactory labels sync [--dry-run] [--json] [--include-type-labels]

Manage the factory label set on GitHub. create only adds missing labels;
check reports missing or drifted labels; sync creates missing labels and
repairs drifted colors/descriptions.`,
  subcommands: {
    create: { flags: ["dry-run", "json"] },
    check: { flags: ["json", "include-type-labels"] },
    sync: { flags: ["dry-run", "json", "include-type-labels"] },
  },
  json: ["create", "check", "sync"],
};
