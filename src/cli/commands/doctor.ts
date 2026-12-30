import type { CommandMetadata } from "../command-metadata.js";

export const doctorCommand: CommandMetadata = {
  name: "doctor",
  help: `sfactory doctor [--json] [--workflow <issue|pr-triage>]

Audit environment, configuration, managed files, security posture, and GitHub
readiness. Warnings do not fail unscoped doctor but can block parts of the
workflow. --workflow adds an opt-in repository-level readiness verdict for
issue implementation or isolated PR triage; workflow blockers fail the command.`,
  flags: ["json", "workflow"],
  json: "always",
};
