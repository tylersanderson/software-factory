import type { CommandMetadata } from "../command-metadata.js";

export const initCommand: CommandMetadata = {
  name: "init",
  help: `sfactory init [--yes] [--dry-run] [--force] [--json] [--verify-command <command>]
                        [--skip-package-scripts] [--install-git-hooks|--no-install-git-hooks]
                        [--templates|--no-templates] [--copy-config|--no-copy-config]
                        [--setup-commands|--no-setup-commands] [--agents <targets>]
                        [--agent-hooks|--no-agent-hooks] [--agent-skills|--no-agent-skills]
                        [--agent-instructions|--no-agent-instructions]
                        [--remote <name>] [--no-fetch] [--advanced]
                        [--install-mode <linked|vendored>]

Initialize sfactory in the current repository. Interactive by default;
--yes accepts detected defaults.

Core options:
  --yes                     accept detected defaults without prompting
  --dry-run                 preview the initialization without writing files
  --force                   back up and replace an existing factory config
  --json                    emit machine-readable output (requires --yes)
  --verify-command <cmd>    set the canonical verification command

Agent integration:
  --agents <targets>        comma-separated agent targets, or none
  --agent-hooks / --no-agent-hooks
  --agent-skills / --no-agent-skills
  --agent-instructions / --no-agent-instructions

Worktree setup:
  --copy-config / --no-copy-config
  --setup-commands / --no-setup-commands
  --templates / --no-templates

Mode & advanced:
  --install-mode <linked|vendored>
  --install-git-hooks / --no-install-git-hooks
  --skip-package-scripts
  --remote <name>           choose the git remote used for GitHub operations
  --no-fetch                disable remote fetching in generated workflows
  --advanced                prompt for isolation, hooks, and hardening options

linked mode resolves runtime, skills, schema, and context from the installed
sfactory package so npm install delivers updates; vendored copies them into the
repository (the default for non-Node projects and global/npx usage).`,
  flags: [
    "yes",
    "dry-run",
    "force",
    "verify-command",
    "skip-package-scripts",
    "install-git-hooks",
    "no-install-git-hooks",
    "templates",
    "no-templates",
    "copy-config",
    "setup-commands",
    "no-copy-config",
    "no-setup-commands",
    "agents",
    "agent-hooks",
    "no-agent-hooks",
    "agent-skills",
    "no-agent-skills",
    "agent-instructions",
    "no-agent-instructions",
    "remote",
    "no-fetch",
    "advanced",
    "install-mode",
    "json",
  ],
  json: "always",
};
