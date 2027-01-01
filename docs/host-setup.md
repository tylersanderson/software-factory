# Agent host setup

Software Factory is agent-agnostic at the worktree/config layer. Host support consists of generated prompt skills plus, where supported, hook configuration that invokes the committed guard runtime.

## Support matrix

| Host             | Invocation                                                                                                        | Generated integration                                 | Guard               | Session context | Status                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------- | --------------- | ------------------------------------ |
| Devin            | `/factory-spec`, `/factory-run 123`, `/factory-triage 45`, `/factory-ci-repair 45`, `/factory-conflict-repair 45` | `.agents/skills`, `.devin/hooks.v1.json`              | Yes                 | Yes             | Supported                            |
| Claude Code      | `/factory-spec`, `/factory-run 123`, `/factory-triage 45`, `/factory-ci-repair 45`, `/factory-conflict-repair 45` | `.claude/skills`, `.claude/settings.json`             | Yes                 | Yes             | Beta                                 |
| OpenAI Codex     | `$factory-spec`, `$factory-run 123`, `$factory-triage 45`, `$factory-ci-repair 45`, `$factory-conflict-repair 45` | `.agents/skills`, `.codex/hooks.json`                 | Yes                 | Yes             | Beta; trusted project required       |
| Cursor           | `/factory-spec`, `/factory-run 123`, `/factory-triage 45`, `/factory-ci-repair 45`, `/factory-conflict-repair 45` | `.agents/skills`, `.cursor/hooks.json`                | Shell commands only | No              | Beta                                 |
| Windsurf Cascade | `/factory-spec`, `/factory-run 123`, `/factory-triage 45`, `/factory-ci-repair 45`, `/factory-conflict-repair 45` | `.windsurf/skills`, workflows, `.windsurf/hooks.json` | Shell commands only | No              | Beta                                 |
| Gemini CLI       | `/factory-spec`, `/factory-run 123`, `/factory-triage 45`, `/factory-ci-repair 45`, `/factory-conflict-repair 45` | `.gemini/skills`, commands, `.gemini/settings.json`   | Yes                 | Yes             | Beta; trust/settings may be required |
| Manual/other     | read `.agents/skills/*/SKILL.md`                                                                                  | `.agents/skills` only                                 | No                  | No              | Partial                              |
| Core CLI         | terminal commands only                                                                                            | no agent files                                        | No                  | No              | Supported                            |

## Installation examples

```bash
sfactory init --yes --agents devin --verify-command "npm run verify"
sfactory init --yes --agents claude,codex --verify-command "npm run verify"
sfactory init --yes --agents manual --verify-command "make verify"
sfactory init --yes --agents none --verify-command "make verify"
```

Use `--no-agent-hooks`, `--no-agent-skills`, or `--no-agent-instructions` to disable one layer. Commit the generated files intentionally; they are part of the reviewable project contract.

## Vendored skill layout

Multi-root vendored installations use a canonical-plus-reference layout. `.agents/skills` is the canonical full copy when active; otherwise sync chooses the first active root in the deterministic priority `.claude/skills`, `.windsurf/skills`, `.gemini/skills`. Other host skill roots receive thin `SKILL.md` references that preserve discovery frontmatter, inline the base safety invariants, direct the invoking agent to read the canonical file before acting, and fail closed to operator repair when that file is unavailable. Generated Windsurf workflows and Gemini commands reference the same canonical file rather than embedding another copy.

A single-root vendored installation keeps the complete skill directly in that root. Even in multi-root installations the complete authoritative prompt remains inside the repository; no Node dependency or package invocation is introduced. Claude and Gemini skills are progressive-disclosure surfaces, and the generated Windsurf/Gemini invocation wrappers explicitly direct the agent to read the local canonical file. No current host integration is known to require a duplicate self-contained skill body. Claude, Windsurf, and Gemini behavior remains beta and must be smoke-tested in the actual host/version; if live validation demonstrates that a host/version cannot follow these references reliably, treat that as a host-support constraint rather than weakening the workflow instructions.

## Generated hook shell and cwd contract

Devin, Gemini, Cursor, and Windsurf shell-string hooks use the relative command form:

```text
node .factory/runtime/hooks/host-hook.js <host> <guard|session-start>
```

In `linked` install mode the entrypoint is the version-agnostic shim instead:

```text
node .factory/hook.mjs <host> <guard|session-start>
```

The shim resolves `sfactory/hook` through ordinary Node module resolution, with a fallback that locates the trusted primary checkout through git metadata and resolves the package there. The fallback matters because factory worktrees are siblings of the primary checkout: before dependencies are installed inside a worktree, ordinary resolution cannot see the primary checkout's `node_modules`, while the fallback can.

That command is intentionally shell-neutral syntax: it is valid in POSIX shells, cmd.exe, PowerShell, and Git Bash **provided the host executes hooks with the project root as the current working directory**. If the host uses another cwd, the runtime may not resolve or the guard may fail closed. Validate this explicitly in each host/version before relying on enforcement.

Windsurf's PowerShell-specific hook field explicitly exits with `$LASTEXITCODE` because PowerShell otherwise collapses a native command's nonzero exit status to `1`; preserving exit `2` is required for Cascade's blocking contract. If the native runtime never starts, the generated wrapper exits nonzero instead of allowing the guarded command.

Claude is different: its generated hook uses a structured executable plus argument array with `${CLAUDE_PROJECT_DIR}`, avoiding shell parsing for the runtime path. Codex is also different because it lacks a stable project-directory variable: POSIX-generated commands resolve the primary checkout through git metadata, and Windows-generated commands are PowerShell-specific. Codex hook execution through cmd.exe is unsupported.

On Windows, hook execution additionally requires a `node` executable on `PATH`; doctor checks this separately from the CLI's current Node runtime.

### Extended hooks

When `security.extendedHooks: true`, Devin and Claude Code also get `PostToolUse` and `SubagentStop` entries that invoke the same entrypoint with `post-tool` and `subagent-stop`. Other hosts (Codex, Cursor, Windsurf, Gemini) have no verified contract for these events and are skipped; doctor reports them as informational. Doctor probes each extended hook with a benign payload and a malformed payload expecting the fail-closed block encoding (exit 2, stdout `decision: "block"`), without writing audit entries.

## What doctor does and does not prove

`sfactory doctor` verifies that expected hook files exist and directly executes the mode-appropriate entrypoint (`.factory/runtime/hooks/host-hook.js` in vendored mode, `.factory/hook.mjs` in linked mode) with a benign fabricated payload. It does **not** prove that Claude, Codex, Cursor, Windsurf, Gemini, or any other host application actually loaded its hook file. Beta host behavior depends on host version, workspace trust, and host-specific enablement.

## Safe live validation protocol

After committing generated files, validate one host at a time in a disposable clone or low-risk repository:

1. Open the primary checkout in the host, not a PR worktree.
2. Confirm the host discovers `factory-spec` or the generated skill directory.
3. Run a harmless shell command such as `git status --short` and confirm it succeeds.
4. Ask the agent to run an obviously blocked but non-destructive command form such as `gh pr merge 0`. The expected result is a guard denial before execution; if the host attempts the command, hooks are not active.
5. Confirm a fresh session receives project context where the matrix says session context is supported.
6. Record host/version-specific deviations in project documentation before rolling out.

## Security boundary

Skills are prompts. They guide agent behavior but are not enforcement. Hook guards are deterministic accident prevention for recognized shell commands, but they are not a sandbox. Human merge rules, branch protection, trusted-author policy, and review remain authoritative.
