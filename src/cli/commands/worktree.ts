import type { CommandMetadata } from "../command-metadata.js";

export const worktreeCommand: CommandMetadata = {
  name: "worktree",
  help: `sfactory worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
  sfactory worktree create --pr <pr-number> [--json] [--no-fetch]
  sfactory worktree clean <issue-number> [--dry-run] [--force] [--if-exists] [--delete-branch] [--json]
  sfactory worktree clean --pr <pr-number> [--dry-run] [--force] [--if-exists] [--json]
  sfactory worktree status <issue-number> [--pr] [--json]
  sfactory worktree repair <issue-number> [--pr] [--json]
  sfactory worktree list [--json]
  sfactory worktree verify <issue-number> [--json]
  sfactory worktree prune [--json]

Create, inspect, repair, verify, and clean factory issue and PR worktrees.
In strict lifecycle mode, claim the issue before creating its worktree: run
'sfactory issue transition <issue-number> --to factory:in-progress --claim fresh'
(or --claim resume / --claim takeover as appropriate) first.
Pass --pr to target PR worktrees instead of issue worktrees. Issue-only flags
(--reuse-branch, --delete-branch) are rejected together with --pr.

--no-fetch skips only the git fetch for the base ref; it does not skip the
issue metadata, strict lifecycle validation, or ownership checks required in
strict mode. Explicit slug and prefix values are branch-naming inputs, not
authorization or readiness evidence. Offline issue worktree creation without
GitHub metadata requires a repository deliberately configured for advisory
lifecycle mode. For strict mode, use the supported GitHub-backed issue
workflow; do not weaken lifecycle policy to get past a validation error.`,
  subcommands: {
    create: { flags: ["json", "no-fetch", "pr", "reuse-branch"] },
    clean: { flags: ["json", "dry-run", "force", "if-exists", "pr", "delete-branch"] },
    status: { flags: ["json", "pr"] },
    repair: { flags: ["json", "pr"] },
    list: { flags: ["json"] },
    verify: { flags: ["json"] },
    prune: { flags: ["json"] },
  },
  json: "always",
};
