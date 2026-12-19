# software-factory

`@tylersanderson/software-factory` is an opinionated **human-in-the-loop software factory harness** for coding agents.

It packages a repeatable GitHub issue-to-PR workflow:

```text
spec:draft → factory:ready → factory:in-progress → factory:in-review → human merge
```

The workflow combines structured specifications, isolated git worktrees, deterministic verification gates, independent review, and mechanical guardrails against common accidents such as direct pushes to the base branch or agent-initiated PR merges.

## Product scope

- **GitHub-only in this release.** Issue metadata, labels, PR metadata, and PR checkout use `gh` and GitHub. GitLab, Bitbucket, and local-only providers are not implemented.
- **Human merge only.** Agents may open and update PRs but must never merge them.
- **Layered controls, not sandboxing.** Strict lifecycle metadata, approval artifacts, isolated PR execution, and the exec guard reduce common attack/accident paths, but they are not a complete security boundary and do not make malicious or prompt-injected code safe.
- **Node-based CLI.** Node.js 22.14+ is required even when the target project is not a Node project.

## Compatibility matrix

| Host                  | Core worktree CLI |                                          Workflow skills |  Mechanical shell guard | Session context | Status                                                   |
| --------------------- | ----------------: | -------------------------------------------------------: | ----------------------: | --------------: | -------------------------------------------------------- |
| Devin                 |               Yes |                                         `.agents/skills` |  `.devin/hooks.v1.json` |             Yes | Supported                                                |
| Claude Code           |               Yes |                                         `.claude/skills` | `.claude/settings.json` |             Yes | **Beta**                                                 |
| OpenAI Codex          |               Yes |                                         `.agents/skills` |     `.codex/hooks.json` |             Yes | **Beta; trusted project required**                       |
| Cursor                |               Yes |                                         `.agents/skills` |    `.cursor/hooks.json` |              No | **Beta**                                                 |
| Windsurf Cascade      |               Yes |                        `.windsurf/skills` plus workflows |  `.windsurf/hooks.json` |              No | **Beta**                                                 |
| Gemini CLI            |               Yes |                           `.gemini/skills` plus commands | `.gemini/settings.json` |             Yes | **Beta; workspace trust/skills setting may be required** |
| Manual / other agents |               Yes | `.agents/skills` for humans or compatible agents to read |                      No |              No | Partial                                                  |
| Core CLI only         |               Yes |                                                       No |                      No |              No | Supported                                                |

Beta adapters generate host hook configuration from documented hook shapes and have fixture-based tests, but they still need validation in live host versions. Treat them as guardrail conveniences, not proof of enforcement.

Malformed guard input, missing shell-command payloads, and internal guard evaluation errors fail closed: the host receives an explicit deny/block response with a visible “guard unavailable” reason rather than silently losing mechanical protection. This intentionally favors prevention over convenience for misconfigured beta adapters.

## OS and shell compatibility

This matrix is distinct from the agent-host matrix above. “Supported” means the implementation is designed and continuously tested for that combination; beta host applications still require the live validation procedure in [docs/host-setup.md](docs/host-setup.md).

| Area                                 | macOS                                                          | Linux                                                          | Windows                                                                                                                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core CLI on Node 22/24               | Supported (zsh/bash-compatible operator workflow)              | Supported (bash/zsh/sh-compatible operator workflow)           | Supported from PowerShell, cmd, or Git Bash for normal npm/git CLI invocation                                                                                                                                                     |
| Structured setup `executable`/`args` | Direct executable lookup, no shell interpretation              | Direct executable lookup, no shell interpretation              | Direct executables plus PATHEXT-aware `.cmd`/`.bat` resolution through cmd.exe; `.ps1` is deliberately not launched implicitly                                                                                                    |
| Explicit setup `shellCommand`        | Interpreted by `/bin/sh`                                       | Interpreted by `/bin/sh`                                       | Interpreted by cmd.exe; commands are inherently shell-dialect-specific                                                                                                                                                            |
| Generated host hook commands         | POSIX-shell compatible; Claude uses structured executable/args | POSIX-shell compatible; Claude uses structured executable/args | Devin/Gemini/Cursor use shell-neutral relative commands valid in cmd, PowerShell, and Git Bash syntax; Windsurf adds a PowerShell-specific exact-exit variant; Codex Windows hooks are PowerShell-specific and cmd is unsupported |
| Optional `.githooks/pre-push`        | Requires `/bin/sh` (normally present)                          | Requires `/bin/sh` (normally present)                          | Uses the POSIX shell bundled with Git for Windows                                                                                                                                                                                 |

Shell-string host hooks other than Claude and Codex are relative by design and must be executed with the project root as the current working directory. This is part of the host contract validated by `doctor` fixtures, but it cannot be proven for a third-party host until checked live.

Filesystem and tooling boundaries:

- git 2.36 or newer is required because worktree enumeration uses `git worktree list --porcelain -z`; older git versions fail with an explicit `GIT_VERSION_UNSUPPORTED` diagnostic rather than a misleading layout error. Scheduled compatibility CI exercises the exact git 2.36.6 floor in a network-isolated, checksum-pinned test container.
- Config-controlled concrete paths must use portable filenames: Windows-invalid characters, ASCII control characters, reserved device names, and trailing spaces/dots are rejected. Copy destinations must also be unique after separator, Unicode NFC, and case normalization.
- UNC checkouts are warned against on Windows because cmd.exe and some external tools are unreliable with UNC current directories; use a local or mapped checkout. Long paths should use Windows long-path support plus `git config --global core.longpaths true` where appropriate.
- Symlinked or junctioned checkout entry points are canonicalized for safety and have regression coverage, but repository contents that replace managed paths with symlinks are rejected.
- Case-insensitive filesystems and Unicode-normalization aliases are tolerated where the OS provides them. Project-owned configuration must not depend on case-only or normalization-only filename distinctions.
- npm is primarily an installation/bin-shim dependency for consumers. The compatibility target is the npm versions bundled with supported Node releases, with scheduled pack/build smoke coverage for exact npm 10.9.11, 11.21.3, and 12.2.3 on Linux, macOS, and Windows. Maintainer release tooling and pack smoke use Windows-aware `.cmd` execution when run on Windows.

## Requirements

- Node.js 22.14 or newer for the CLI and generated hook runtime;
- npm/npx for package installation and exact-version invocation (normally bundled with Node);
- git 2.36 or newer;
- GitHub CLI (`gh`) for issue/PR metadata, labels, and PR worktree checkout;
- a GitHub-hosted repository for the complete spec/run/review/triage workflow;
- a project verification command such as `npm run verify`, `make verify`, or `./scripts/verify`;
- `gh auth login` and a git remote matching `provider.remote` (default `origin`) for full readiness.

Manual issue worktrees with an explicit slug/prefix can work without GitHub metadata, but labels, PR worktrees, issue metadata inference, and the packaged end-to-end workflow are GitHub-scoped.

## Quick start

Use only the exact scoped package name `@tylersanderson/software-factory`. The unscoped `software-factory` npm package is unrelated and must not be substituted. If the scoped package is not yet visible on npm, the release has not been published. Do not fall back to the unscoped name. For a reviewed unreleased source checkout, build a tarball explicitly:

```bash
git clone https://github.com/tylersanderson/software-factory.git
cd software-factory
git checkout <reviewed-commit-or-tag>
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
npm pack --ignore-scripts
# in the consumer project, either copy the tarball to a stable project-relative
# location before installing it as a dependency:
mkdir -p vendor/software-factory
cp /path/to/software-factory/tylersanderson-software-factory-<version>.tgz vendor/software-factory/
npm install --save-dev ./vendor/software-factory/tylersanderson-software-factory-<version>.tgz
# or for a global/non-Node installation:
npm install --global /path/to/software-factory/tylersanderson-software-factory-<version>.tgz
```

The source-build and vendoring example above is bash-oriented because of `mkdir -p` and `cp`; the npm/npx commands themselves are shell-neutral. In PowerShell, the equivalent vendoring commands are:

```powershell
New-Item -ItemType Directory -Force vendor\software-factory
Copy-Item C:\path\to\software-factory\tylersanderson-software-factory-<version>.tgz vendor\software-factory\
npm install --save-dev .\vendor\software-factory\tylersanderson-software-factory-<version>.tgz
```

A raw source checkout does not contain `dist/`; installing it directly will not produce a working CLI unless it has been built first.

Do not commit an npm `file:` dependency that points at a machine-specific absolute or temporary tarball path; it will not resolve on other machines or in CI. Committing a vendored pre-release tarball is an intentional temporary exception and should be replaced with the exact published npm version after release.

In a Node project:

> **Pre-1.0 compatibility:** minor releases may contain intentional breaking changes. Pin exact versions and review [docs/compatibility.md](docs/compatibility.md) before upgrading.

```bash
npm install --save-dev --save-exact @tylersanderson/software-factory@0.1.0
npx --package @tylersanderson/software-factory@0.1.0 software-factory init --yes --verify-command "npm run verify"
npx --package @tylersanderson/software-factory@0.1.0 software-factory labels create
npx --package @tylersanderson/software-factory@0.1.0 software-factory doctor
```

For a non-Node project, install globally or run through `npx --package` with an exact version:

```bash
npm install --global @tylersanderson/software-factory@0.1.0
software-factory init --yes --verify-command "make verify"
software-factory doctor

# or without a global install:
npx --package @tylersanderson/software-factory@0.1.0 software-factory init --yes --verify-command "make verify"
```

Interactive init asks which agent targets to install. Noninteractive init can select them explicitly:

```bash
# Devin only
software-factory init --yes --agents devin

# Several beta hosts at once
software-factory init --yes --agents claude,codex,cursor,windsurf,gemini

# Skills/instructions for a human or unsupported agent, with no hook parity claim
software-factory init --yes --agents manual

# Core CLI only; no host hooks, skills, or AGENTS.md integration
software-factory init --yes --agents none
```

Use `--no-agent-hooks`, `--no-agent-skills`, or `--no-agent-instructions` to disable individual integration layers. `labels create` requires `gh` authentication and a GitHub remote.

Use `--remote <name>` when the GitHub remote is not `origin`, and `--no-fetch` when init should configure offline/local-base behavior. Both can also be edited later under `provider` in `.factory/config.json`.

`init` writes `.factory/config.json` and syncs managed files. Depending on selected targets this can include:

```text
.factory/config.json       project-owned adapter configuration
.factory/context.md        generated operating contract for agents
.factory/manifest.json     managed-file ownership/hashes
.factory/.gitignore        ignores local locks/journals/backups/worktree state
.factory/runtime/          generated hook runtime; do not edit
.agents/skills/            vendor-neutral skills for Devin/Codex/Cursor/manual use
.claude/skills/            Claude Code skills
.windsurf/skills/          Windsurf skills
.windsurf/workflows/       Windsurf slash-command workflow wrappers
.gemini/skills/            Gemini CLI skills
.gemini/commands/          Gemini slash-command wrappers
.devin/hooks.v1.json       merged Devin hook configuration
.claude/settings.json      merged Claude hook configuration
.codex/hooks.json          merged Codex hook configuration
.cursor/hooks.json         merged Cursor hook configuration
.windsurf/hooks.json       merged Windsurf hook configuration
.gemini/settings.json      merged Gemini hook configuration
AGENTS.md                  managed factory instruction block
```

Commit the files for the hosts your project intentionally supports. They are part of the project's reviewable workflow contract.

Interactive `init` asks before adding detected `.env.example` copy rules or dependency install setup commands, defaulting to no. npm, pnpm, yarn, and bun lockfiles are detected. With `--yes`, those behaviors are not silently enabled; pass explicit `--copy-config` and/or `--setup-commands` only when you have decided they are safe. After installation, init prints remaining readiness gaps.

## First successful factory run

The first end-to-end run should exercise the specification gate, not bypass it:

```bash
software-factory labels create   # once, after gh auth login and remote setup
gh issue create \
  --title "Small test task" \
  --label spec:draft \
  --body "Rough idea: add a small, reversible improvement."
```

Then invoke `factory-spec` in the selected agent host. The agent inspects the repository, asks only necessary questions, shows a proposed testable issue body, and waits for confirmation. Only after confirmation does it publish the specification and ask the human operator to run `software-factory issue mark-ready <issue-number>` interactively. Agents never mutate lifecycle labels directly.

After the issue is labeled `factory:ready`, invoke `factory-run <issue>` in the host. Use `factory-triage <pr>` only for PR verification/repair work; it is not the implementation entrypoint.

| Host         | Specification invocation                                  | Implementation invocation                                | Triage invocation                                           |
| ------------ | --------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- |
| Devin        | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      |
| Claude Code  | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      |
| Codex        | `$factory-spec` or mention the skill                      | `$factory-run <issue>` or mention the skill              | `$factory-triage <pr>` or mention the skill                 |
| Cursor       | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      |
| Windsurf     | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      |
| Gemini CLI   | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      |
| Manual/human | Read `.agents/skills/factory-spec/SKILL.md` and follow it | Read `.agents/skills/factory-run/SKILL.md` and follow it | Read `.agents/skills/factory-triage/SKILL.md` and follow it |

These are agent skills/prompts, not shell commands. Do not type `/factory-run` into a terminal. The terminal commands that the workflows use are rendered in `.factory/context.md`.

For a minimal manual validation, use a small reversible documentation or test issue. Verify that the agent creates a sibling worktree, runs the configured verification gate, runs independent review, opens a PR, and does not merge it.

## Typical workflow

### 1. Refine an idea

Invoke `factory-spec` for your host. The agent inspects the actual project, resolves ambiguity, proposes testable acceptance criteria, and waits for confirmation. The human operator then runs `software-factory issue mark-ready <issue>` interactively to apply `factory:ready`.

### 2. Implement the issue

Invoke `factory-run` for your host. The agent claims the issue, creates an isolated worktree, implements and verifies within a bounded repair budget, runs independent `factory-review`, and opens a PR linking `Closes #<issue>`.

### 3. Human review and merge

Agents never merge. A human reviews the PR, waits for required checks, and merges.

### 4. Clean up

```bash
software-factory worktree clean 123
```

Useful scripting options:

```bash
software-factory worktree clean 123 --if-exists
software-factory worktree clean 123 --force   # deliberate dirty-worktree removal
software-factory worktree clean 123 --delete-branch   # also delete the merged issue branch
```

Branches are not deleted implicitly. If a branch already exists when recreating a worktree, creation fails closed; inspect and delete it intentionally, or pass `--reuse-branch` when continuing it is deliberate.

## PR triage onboarding

PR worktree creation is intentionally unavailable for a default installation until you configure trusted authors. Dynamic PR verification is also fail-closed until you configure isolation. Relevant defaults are:

```json
{
  "worktree": {
    "prCheckout": "trusted-authors",
    "prSetup": "never",
    "trustedPrAuthors": []
  },
  "security": {
    "prExceptionMode": "artifact",
    "prExecutionMode": "isolated"
  },
  "isolation": {
    "provider": "none",
    "image": "",
    "network": "none"
  }
}
```

To triage Dependabot PRs intentionally, add complete author login forms after reviewing the risk (matching is case-insensitive because GitHub account identity is case-insensitive):

```json
{
  "worktree": {
    "trustedPrAuthors": ["app/dependabot", "dependabot[bot]"]
  }
}
```

Then choose an isolation provider deliberately. For example, configure a trusted internal image and Docker or Podman:

```json
{
  "isolation": {
    "provider": "docker",
    "image": "registry.example.com/factory-verifier:2025-01",
    "network": "none"
  }
}
```

Use `software-factory pr inspect <pr>`, `software-factory pr approve <pr>` when exceptions require human approval, and `software-factory pr verify <pr>` for dynamic verification. Keep `prSetup` at `never` unless you understand that dependency installation in a PR checkout can execute PR-controlled code. Approval artifacts never override `prSetup: "never"`.

## CLI overview

The complete flag, output, error-code, and JSON reference is in [docs/cli.md](docs/cli.md).

```text
software-factory init [options]
software-factory doctor [--json]
software-factory sync [--check] [--dry-run] [--force] [--package-scripts]
software-factory uninstall [--dry-run] [--force] [--include-config]
software-factory recover [--force]
software-factory worktree create <issue> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
software-factory worktree clean <issue> [--force] [--if-exists] [--delete-branch]
software-factory worktree create-pr <pr> [--json] [--no-fetch]
software-factory worktree clean-pr <pr> [--force] [--if-exists]
software-factory worktree status <issue> [--json]
software-factory worktree status-pr <pr> [--json]
software-factory worktree repair <issue> [--json]
software-factory worktree repair-pr <pr> [--json]
software-factory worktree verify <issue> [--json]
software-factory worktree prune [--json]
software-factory issue inspect <issue> [--json]
software-factory issue mark-ready <issue>
software-factory issue transition <issue> --to <lifecycle-label> [--json]
software-factory pr inspect <pr> [--json]
software-factory pr approve <pr>
software-factory pr verify <pr> [--json]
software-factory pr exec <pr> --command <command> [--json]
software-factory pr apply-risk-label <pr> [--json]
software-factory labels create [--dry-run]
software-factory port issue <number>
software-factory port pr <number>
```

### Machine-readable output

`worktree --json`, lifecycle/PR inspection `--json`, PR execution `--json`, and `doctor --json` include `schemaVersion: 1` and a stable `type` discriminator alongside their payload fields. Worktree results expose structured `nextAction` data rather than host-specific slash-command text. Fatal CLI errors include structured bracketed codes for the primary failure classes (`CONFIG_INVALID`, `CONFIG_SCHEMA_VERSION_UNSUPPORTED`, `MANIFEST_CORRUPT`, `JOURNAL_CORRUPT`, `SYNC_CONFLICT`, `OPERATION_IN_PROGRESS`, `RECOVERY_REQUIRED`, `EXTERNAL_TOOL_MISSING`, `GIT_VERSION_UNSUPPORTED`, `WORKTREE_STALE_METADATA`, `WORKTREE_BRANCH_EXISTS`, `PR_TRUST_REFUSED`, `CONTROL_PLANE_REFUSED`, `ISSUE_LIFECYCLE_REFUSED`, `PR_APPROVAL_REQUIRED`, `ISOLATION_UNAVAILABLE`, `VERIFICATION_FAILED`, `CLI_USAGE`, `INVALID_INPUT`, `GITHUB_API_ERROR`, `GIT_OPERATION_FAILED`, `COMMAND_FAILED`, `WORKTREE_INVALID`, `SETUP_FAILED`, and `PR_APPROVAL_INVALID`); automation should still treat any nonzero exit as failure.

### CLI invocation in Node projects

When `package.json` is present, `init` adds `factory:worktree*` package script aliases unless `--skip-package-scripts` is used. `sync --package-scripts` performs the same conservative merge later. Existing aliases with different values are reported as conflicts rather than overwritten. If aliases are already correct, `package.json` is left byte-for-byte unchanged.

Generated `.factory/context.md` renders aliases for the detected package manager where possible (`npm`, `pnpm`, `yarn`, or `bun`). If aliases are skipped, consumers use the globally installed `software-factory` binary or an explicit exact-version scoped `npx --package` invocation. Never use bare `npx software-factory`: without an installed local bin, npm may resolve the unrelated unscoped `software-factory` package.

By default worktrees are siblings of the primary checkout:

```text
repo/
repo-wt-123/       # issue 123
repo-wt-pr-456/    # PR 456
```

This layout, the templates, the remote name, fetching, and port ranges are configurable. Default local port suggestions are:

- primary checkout: `3100`
- issue `n`: `3101 + (n % 90)`
- PR `n`: `3201 + (n % 90)`

## Configuration

The project adapter lives in `.factory/config.json`. A typical Node project:

```json
{
  "$schema": "https://raw.githubusercontent.com/tylersanderson/software-factory/v0.1.0/assets/schema/factory-config.schema.json",
  "agents": {
    "targets": ["devin"],
    "hooks": true,
    "skills": true,
    "instructions": true
  },
  "provider": { "type": "github", "remote": "origin", "fetch": true },
  "layout": {
    "worktreeParent": "..",
    "issueName": "{repo}-wt-{number}",
    "prName": "{repo}-wt-pr-{number}"
  },
  "ports": { "primary": 3100, "issueBase": 3101, "prBase": 3201, "modulo": 90 },
  "baseBranch": "main",
  "verifyCommand": "npm run verify",
  "verificationGuidance": ["Run targeted tests for changed behavior."],
  "projectDocs": ["AGENTS.md"],
  "worktree": {
    "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }],
    "setupCommands": [
      {
        "executable": "npm",
        "args": ["ci"],
        "ifFileExists": "package-lock.json",
        "ifMissing": "node_modules"
      }
    ],
    "prCheckout": "trusted-authors",
    "prSetup": "never",
    "trustedPrAuthors": []
  },
  "risk": { "label": "risk:high", "paths": [] },
  "maintenance": {},
  "review": { "required": true, "skill": "factory-review" },
  "maxRepairCycles": 3,
  "security": {
    "lifecycleMode": "strict",
    "readyApprovers": [],
    "prExceptionMode": "artifact",
    "prExecutionMode": "isolated",
    "strictCommandPolicy": true
  },
  "isolation": {
    "provider": "none",
    "image": "",
    "network": "none",
    "pull": "missing",
    "readOnlyRootfs": true,
    "memory": "2g",
    "pidsLimit": 256,
    "timeoutSeconds": 1800,
    "customRunner": { "executable": "", "args": [] }
  }
}
```

Project config is not schema-versioned. Unknown or obsolete fields are rejected rather than silently migrated. See [docs/configuration.md](docs/configuration.md), [docs/migration.md](docs/migration.md), and [examples/](examples/) for details.

## Upgrades, drift detection, disabling, and uninstall

Pre-1.0 minor releases may intentionally break CLI, config, generated-file, hook, skill, machine-JSON, or programmatic API compatibility. Read [docs/compatibility.md](docs/compatibility.md) and the target release notes before upgrading; exact-version pinning is the supported posture.

Managed files are versioned and hashed in `.factory/manifest.json`.

```bash
npm install --save-dev --save-exact @tylersanderson/software-factory@<new-version>
# update the versioned $schema URL in .factory/config.json after reviewing release notes
software-factory sync --check  # preview drift; also useful in CI
software-factory sync          # update managed files after review
software-factory sync --force  # overwrite user-modified managed files intentionally
```

To disable host integration while keeping the core CLI and config, edit `.factory/config.json` so `agents.targets` is empty (or rerun init with `--agents none` and `--force` after reviewing the overwrite), then run `software-factory sync`.

To remove generated integration:

```bash
software-factory uninstall --dry-run
software-factory uninstall
```

Uninstall removes generated runtime/skills/context/hook entries/factory package aliases and the managed factory instruction block. It preserves `.factory/config.json` unless `--include-config` is explicitly passed. Files not recorded in the manifest are not deleted implicitly. Customized hook entries, customized package script aliases, and unrelated files are preserved where possible; modified managed files require `--force`. Before a forced overwrite/removal of user-modified content, the original bytes are copied below `.factory/backups/`, so the factory directory may intentionally remain after uninstall to retain those backups.

Mutating sync/init/uninstall operations are serialized with a lock and write `.factory/operation-journal.json` before changing managed state. A later mutation refuses to overwrite an interrupted journal until recovery is explicit. `doctor` reports an interrupted journal. Run `software-factory recover` for instructions, inspect the checkout, then run `software-factory recover --force` to repair using conservative forced synchronization or uninstall recovery. Forced recovery preserves modified user content in backups before replacing it.

Issue and PR worktrees also record preparation provenance in `.factory/worktree-state/`: branch/base commit, copied template list, setup command list, and copy/setup completion. Use `worktree status`, `repair`, and `prune` to inspect incomplete preparation, repair stale factory-owned git metadata, or remove orphaned registrations.

## Security notes

- Keep `worktree.prSetup` at `never` unless you understand that dependency installation in a PR checkout can execute PR-controlled code.
- Issue lifecycle enforcement is strict by default. `software-factory issue mark-ready` is the interactive human approval path; agents must not mutate lifecycle labels directly.
- PR checkout is limited to trusted authors by default. Exceptions use local artifacts created by interactive `software-factory pr approve`; artifacts bind exact head/base commits but are local records, not portable cryptographic proof.
- PRs that modify agent instructions, hooks, rules, `.factory`/`.devin`/`.agents`/`.claude` and similar control-plane files, dependency/build control files, or CI control files are refused unless explicitly approved after human review.
- Dynamic dependency/build/test/verification execution in PR worktrees uses configured Docker/Podman/custom isolation by default. `isolation.provider: "none"` fails closed rather than executing on the host; `security.prExecutionMode: "host"` is an explicit unsafe compatibility setting.
- Tracked/relative `core.hooksPath` configurations are incompatible with PR worktree creation and fail closed. Factory-controlled PR checkout also forces a temporary empty hooks path and uses a detached HEAD.
- Use GitHub branch protection and required checks in addition to the local guard.
- Treat public issue and PR text as prompt-injection input. Maintainers should review content before approving readiness; `security.readyApprovers` can optionally enforce complete ready-label actor login identities using case-insensitive GitHub account matching.
- Do not configure copying of real `.env` files, credentials, or key material into worktrees.
- The guard additionally blocks destructive local work destruction (`git clean -f`, `git reset --hard`), `core.hooksPath` redirection through persistent `git config` writes or `git -c`/`--config-env`/`GIT_CONFIG_*` injection, base-branch deletion/rename/force-update forms, `git/refs` mutations and `gh repo delete`/`archive` through the GitHub API, and catastrophic recursive removal shapes including trailing-slash home variants.
- `FACTORY_ALLOW_PRIMARY_CHECKOUT=1` is an escape hatch for primary-checkout protections; use it only intentionally. `FACTORY_ALLOW_DESTRUCTIVE_LOCAL=1` re-enables forced `git clean`/`git reset --hard` for a session that intentionally accepts permanent work destruction.

See [SECURITY.md](SECURITY.md) and [docs/security.md](docs/security.md).

## Documentation

Start here, then use the detailed references as needed:

- [Documentation index](docs/README.md)
- [Factory workflow](docs/workflow.md)
- [Configuration reference](docs/configuration.md)
- [CLI reference](docs/cli.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Programmatic API](docs/api.md)
- [Agent host setup](docs/host-setup.md)
- [Manual CLI operation](docs/manual-operator.md)
- [Managed-file ownership](docs/ownership.md)
- [Upgrading](docs/upgrading.md)
- [Security guide](docs/security.md)
- [Glossary](docs/glossary.md)
- [Examples](examples/)

## Development

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
```

The repository `.npmrc` also sets `ignore-scripts=true`; the explicit flags make that hardening visible. The verification gate runs formatting, lint, typecheck, build, tests, and a packed-tarball smoke test. See [CONTRIBUTING.md](CONTRIBUTING.md) for development expectations, [SECURITY.md](SECURITY.md) for private vulnerability reporting, [SUPPORT.md](SUPPORT.md) for support boundaries, [MAINTAINERS.md](MAINTAINERS.md) for maintainer responsibilities, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for participation expectations.

## License

MIT — see [LICENSE](LICENSE).
