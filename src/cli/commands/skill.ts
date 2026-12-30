import type { CommandMetadata } from "../command-metadata.js";

export const skillCommand: CommandMetadata = {
  name: "skill",
  help: `sfactory skill <name>
  sfactory skill list [--json]

Print the authoritative prompt for a factory skill (factory-spec, factory-run,
factory-triage, factory-ci-repair, factory-conflict-repair, factory-review) from the installed sfactory package. Linked-mode
skill stubs invoke this command so prompt updates ship with npm install.`,
  flags: ["json"],
  json: ["list"],
};
