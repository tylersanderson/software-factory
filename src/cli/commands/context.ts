import type { CommandMetadata } from "../command-metadata.js";

export const contextCommand: CommandMetadata = {
  name: "context",
  help: `sfactory context [--json] [--section <section-id>]

Print the project operating contract rendered live from .factory/config.json:
CLI invocation prefix, verification gate, GitHub repository selector, security
posture, high-risk paths, and workflow invocations. In linked install mode this
is the canonical always-up-to-date replacement for .factory/context.md.

--section retrieves one deterministic section (core-rules, commands,
security-posture, agent-targets, verification-guidance, project-documentation,
high-risk-paths, labels, maintenance, workflow-options, or review). With --json,
full output also
exposes a structured sections object; selective output uses the
sfactory.context-section envelope.`,
  flags: ["json", "section"],
  json: "always",
};
