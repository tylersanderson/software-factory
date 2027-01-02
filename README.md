# sfactory

![sfactory — code, build, ship, repeat](docs/images/sfactory-hero.jpg)

> _sfactory, the satisfactory software factory._

`sfactory` is an opinionated **human-in-the-loop software factory harness** for coding agents.

It packages a repeatable GitHub issue-to-PR workflow:

```text
factory:draft → factory:ready → factory:in-progress → factory:in-review → human merge
```

`factory:failed` marks automated workflow failure (reset to `factory:draft` to re-enter); `factory:needs-human` marks escalations that require a human decision.

The workflow combines structured specifications, isolated git worktrees, deterministic verification gates, independent review, and mechanical guardrails against common accidents such as direct pushes to the base branch or agent-initiated PR merges.

## Product scope

- **GitHub-only in this release.** Issue metadata, labels, PR metadata, and PR checkout use `gh` and GitHub. GitLab, Bitbucket, and local-only providers are not implemented.
- **Human merge only.** Agents may open and update PRs but must never merge them.
- **Layered controls, not sandboxing.** Strict lifecycle metadata, approval artifacts, isolated PR execution, and the exec guard reduce common attack/accident paths, but they are not a complete security boundary and do not make malicious or prompt-injected code safe.
- **Node-based CLI.** Node.js 22.14+ is required even when the target project is not a Node project.

## Architecture

![sfactory architecture — coding agent hosts, workflow skills, CLI layers, GitHub integration, isolated worktrees, and human gates](docs/images/architecture-overview.jpg)

Coding agent hosts invoke shared workflow skills over the `sfactory` CLI, which layers deterministic core logic (`src/core`), command orchestration (`src/cli`), host adapters (`src/agents`), hook entrypoints (`src/hooks`), and managed-file sync (`src/sync`). GitHub integration runs through `gh`, each task gets an isolated git worktree, and lifecycle approvals and PR merges stay behind human gates. See [docs/architecture.md](docs/architecture.md) for the full description.

## Compatibility matrix

| Host                  | Core worktree CLI |                                          Workflow skills |              Mechanical shell guard | Session context | Status                                                   |
| --------------------- | ----------------: | -------------------------------------------------------: | ----------------------------------: | --------------: | -------------------------------------------------------- |
| Devin                 |               Yes |                                         `.agents/skills` |              `.devin/hooks.v1.json` |             Yes | Supported                                                |
| Claude Code           |               Yes |                                         `.claude/skills` |             `.claude/settings.json` |             Yes | **Beta**                                                 |
| OpenAI Codex          |               Yes |                                         `.agents/skills` |                 `.codex/hooks.json` |             Yes | **Beta; trusted project required**                       |
| Cursor                |               Yes |                                         `.agents/skills` |   `.cursor/hooks.json` (shell only) |              No | **Beta**                                                 |
| Windsurf Cascade      |               Yes |                        `.windsurf/skills` plus workflows | `.windsurf/hooks.json` (shell only) |              No | **Beta**                                                 |
| Gemini CLI            |               Yes |                           `.gemini/skills` plus commands |             `.gemini/settings.json` |             Yes | **Beta; workspace trust/skills setting may be required** |
| Manual / other agents |               Yes | `.agents/skills` for humans or compatible agents to read |                                  No |              No | Partial                                                  |
| Core CLI only         |               Yes |                                                       No |                                  No |              No | Supported                                                |

Beta adapters generate host hook configuration from documented hook shapes and have fixture-based tests, but they still need validation in live host versions. Treat them as guardrail conveniences, not proof of enforcement.

Malformed guard input, missing shell-command payloads, and internal guard evaluation errors fail closed: the host receives an explicit deny/block response with a visible “guard unavailable” reason rather than silently losing mechanical protection. This intentionally favors prevention over convenience for misconfigured beta adapters.

## Platform compatibility

The core CLI supports macOS, Linux, and Windows on Node 22/24; see [docs/platform-support.md](docs/platform-support.md) for the full OS/shell/filesystem compatibility matrix, including UNC path, long-path, Unicode normalization, and shell-dialect boundaries.

## Requirements

- Node.js 22.14 or newer for the CLI and generated hook runtime;
- npm/npx for package installation and exact-version invocation (normally bundled with Node);
- git 2.36 or newer;
- GitHub CLI (`gh`) for issue/PR metadata, labels, and PR worktree checkout;
- a GitHub-hosted repository for the complete spec/run/review/triage workflow;
- a project verification command such as `npm run verify`, `make verify`, or `./scripts/verify`;
- `gh auth login` and a git remote matching `provider.remote` (default `origin`) for full readiness.

Manual issue worktrees without GitHub metadata are limited to repositories deliberately configured for advisory lifecycle mode. Labels, PR worktrees, issue metadata inference, and the packaged end-to-end workflow are GitHub-scoped.

## Quick start

> **Pre-1.0 compatibility:** minor releases may contain intentional breaking changes. Pin exact versions (`sfactory@<version>`) — never resolve a floating or `latest` version — and review [docs/compatibility.md](docs/compatibility.md) before upgrading.

In a Node project:

```bash
npm install --save-dev --save-exact sfactory@0.3.0
npm exec -- sfactory init --yes --verify-command "npm run verify"
npm exec -- sfactory labels create
npm exec -- sfactory doctor
```

For a non-Node project, install globally or run through `npx` with an exact version:

```bash
npm install --global sfactory@0.3.0
sfactory init --yes --verify-command "make verify"
sfactory doctor

# or without a global install:
npx --yes sfactory@0.3.0 init --yes --verify-command "make verify"
```

Interactive init asks which agent targets to install. Noninteractive init can select them explicitly:

```bash
# Devin only
sfactory init --yes --agents devin

# Several beta hosts at once
sfactory init --yes --agents claude,codex,cursor,windsurf,gemini

# Skills/instructions for a human or unsupported agent, with no hook parity claim
sfactory init --yes --agents manual

# Core CLI only; no host hooks, skills, or AGENTS.md integration
sfactory init --yes --agents none
```

Use `--no-agent-hooks`, `--no-agent-skills`, or `--no-agent-instructions` to disable individual integration layers. `labels create` requires `gh` authentication and a GitHub remote.

Use `--remote <name>` when the GitHub remote is not `origin`, and `--no-fetch` when init should configure offline/local-base behavior. Both can also be edited later under `provider` in `.factory/config.json`.

<details>
<summary>Installing from an unreleased source checkout (building a tarball)</summary>

If the exact version is not yet visible on npm, the release has not been published. For a reviewed unreleased source checkout, build a tarball explicitly (a raw checkout does not contain `dist/`):

```bash
git clone https://github.com/tylersanderson/software-factory.git
cd software-factory
git checkout <reviewed-commit-or-tag>
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
npm pack --ignore-scripts
# in the consumer project, either copy the tarball to a stable project-relative
# location before installing it as a dependency:
mkdir -p vendor/sfactory
cp /path/to/software-factory/sfactory-<version>.tgz vendor/sfactory/
npm install --save-dev ./vendor/sfactory/sfactory-<version>.tgz
# or for a global/non-Node installation:
npm install --global /path/to/software-factory/sfactory-<version>.tgz
```

In PowerShell, the equivalent vendoring commands are:

```powershell
New-Item -ItemType Directory -Force vendor\sfactory
Copy-Item C:\path\to\software-factory\sfactory-<version>.tgz vendor\sfactory\
npm install --save-dev .\vendor\sfactory\sfactory-<version>.tgz
```

Do not commit an npm `file:` dependency that points at a machine-specific absolute or temporary tarball path; it will not resolve on other machines or in CI. Committing a vendored pre-release tarball is an intentional temporary exception and should be replaced with the exact published npm version after release.

</details>

`init` writes `.factory/config.json` and syncs managed files. The exact tree depends on `installMode`:

| Managed content    | `linked` (Node projects with sfactory installed)                                                                                                                                             | `vendored` (self-contained default)                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Hook execution     | `.factory/hook.mjs` thin shim resolving `sfactory/hook`                                                                                                                                      | `.factory/runtime/` copied hook runtime                                                         |
| Skills             | thin stubs resolving `sfactory skill <name>`                                                                                                                                                 | one canonical full prompt copy (plus thin host-specific references in multi-root installations) |
| Config schemas     | referenced from `node_modules/sfactory`                                                                                                                                                      | copied as `.factory/config.schema.json` and `.factory/config.local.schema.json`                 |
| Operating contract | live through `sfactory context`/SessionStart; `.factory/context.md` is also rendered when hooks are disabled or any selected target lacks SessionStart support (Cursor, Windsurf, or manual) | `.factory/context.md` generated in the repository                                               |
| Upgrade behavior   | most runtime/prompt/schema updates arrive with `npm install`                                                                                                                                 | updates require `sfactory sync` after upgrading the CLI                                         |

Depending on selected targets the tree can include:

```text
.factory/config.json        project-owned adapter configuration
.factory/config.local.json  optional gitignored machine override (never committed)
.factory/config.schema.json synced project config schema in vendored mode
.factory/config.local.schema.json synced local-override schema in vendored mode
.factory/context.md         generated operating contract when needed
.factory/manifest.json      managed-file ownership/hashes
.factory/.gitignore         ignores locks/journals/backups/approvals/reviews/worktree/ownership state/local config
.factory/hook.mjs           linked-mode hook shim
.factory/runtime/           vendored hook runtime; do not edit
.prettierignore             project-owned formatter ignore; sfactory manages only its marked vendored-runtime block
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

In multi-root vendored installations `.agents/skills` is the canonical full skill copy when that root is active; otherwise the first active host root in deterministic priority order is canonical. Other host skill roots contain thin reference files that preserve discovery frontmatter, inline the base safety invariants, and point at the canonical file. Windsurf workflows and Gemini commands reference the same canonical file instead of embedding another copy. Single-root vendored installations keep the full copy in that root, so non-Node/self-contained installations remain fully local.

Commit the files for the hosts your project intentionally supports. They are part of the project's reviewable workflow contract. Do **not** commit `.factory/config.local.json`; it is for machine-specific preferences only.

Interactive `init` asks before adding detected `.env.example` copy rules or dependency install setup commands, defaulting to no. npm, pnpm, yarn, and bun lockfiles are detected. With `--yes`, those behaviors are not silently enabled; pass explicit `--copy-config` and/or `--setup-commands` only when you have decided they are safe. Interactive init also explains the selected install mode, shows lower-confidence verification candidates, prints a pre-write plan, and can create labels as a final handoff when GitHub access is available. After installation, init prints remaining readiness gaps.

## Workflow

Every task exercises the specification gate rather than bypassing it. For a first end-to-end validation, use a small, reversible documentation or test issue:

### 1. Create a draft issue and refine it

```bash
sfactory labels create   # once, after gh auth login and remote setup
gh issue create \
  --title "Small test task" \
  --label factory:draft \
  --body "Rough idea: add a small, reversible improvement."
```

Invoke `factory-spec` in your agent host. The agent inspects the repository, asks only necessary questions, proposes testable acceptance criteria, and waits for confirmation. Only after confirmation does it publish the specification and ask the human operator to run `sfactory issue mark-ready <issue-number>` interactively to apply `factory:ready` and record a server-visible digest of the exact issue title/body. Agents never mutate lifecycle labels or readiness bindings directly.

Acceptance criteria may remain prose. They can optionally use one bounded `factory-acceptance-criteria` fenced JSON block with stable ids, criterion text, and `manual`/project-command verification labels; `sfactory issue inspect <issue-number> --json` reports valid bounded entries and warns about malformed opted-in blocks without making them lifecycle errors. Verification labels are untrusted metadata and are never executed automatically. Machine inspection is compact by default and omits the issue body for lifecycle/ownership work; implementation and review explicitly use `--json --view full` when the exact approved body is required. `factory-spec` also keeps specifications within measurable conciseness/splitting budgets and can record repository-relative affected/test paths plus context budgets as untrusted retrieval hints. See [docs/workflow.md](docs/workflow.md#optional-structured-acceptance-criteria) for the exact formats.

### 2. Implement the issue

After the issue is labeled `factory:ready` and inspection reports a matched specification digest binding, invoke `factory-run <issue>` in your host. The agent explicitly claims or resumes issue ownership, creates an isolated sibling worktree, implements and verifies within a bounded repair budget, runs independent `factory-review`, records structured feature or integration review evidence bound to the final exact head/merge-base/spec issue, and opens a PR linking `Closes #<issue>`. Review evidence is workflow evidence only; it is not approval or merge eligibility. Title or body edits invalidate implementation until a human reviews and re-runs `issue mark-ready`; ordinary comments do not. For a legacy issue already in `factory:in-review`, the same interactive command can renew the digest binding without changing lifecycle state or making implementation eligible again. Use `factory-triage <pr>` only for PR verification/repair work; it is not the implementation entrypoint. If factory-owned PR CI fails after the PR is opened, invoke `factory-ci-repair <pr>` in the same host style as the other skills to perform a bounded ownership-checked repair loop. That loop separates actionable repair resolution from hosted-CI evidence completeness: externally blocked required checks remain non-green and non-merge-ready, while evidence-backed provider blockage is reported with operator follow-up instead of automatically becoming `factory:needs-human` solely for that condition. If the factory-owned PR branch conflicts with the base branch, invoke `factory-conflict-repair <pr>` for ownership-checked conflict repair with upstream semantic review, independent replacement-head review evidence, and no force-push.

| Host         | Specification invocation                                  | Implementation invocation                                | Triage invocation                                           | CI repair invocation                                           | Conflict repair invocation                                           |
| ------------ | --------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------- |
| Devin        | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      | `/factory-ci-repair <pr>`                                      | `/factory-conflict-repair <pr>`                                      |
| Claude Code  | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      | `/factory-ci-repair <pr>`                                      | `/factory-conflict-repair <pr>`                                      |
| Codex        | `$factory-spec` or mention the skill                      | `$factory-run <issue>` or mention the skill              | `$factory-triage <pr>` or mention the skill                 | `$factory-ci-repair <pr>` or mention the skill                 | `$factory-conflict-repair <pr>` or mention the skill                 |
| Cursor       | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      | `/factory-ci-repair <pr>`                                      | `/factory-conflict-repair <pr>`                                      |
| Windsurf     | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      | `/factory-ci-repair <pr>`                                      | `/factory-conflict-repair <pr>`                                      |
| Gemini CLI   | `/factory-spec`                                           | `/factory-run <issue>`                                   | `/factory-triage <pr>`                                      | `/factory-ci-repair <pr>`                                      | `/factory-conflict-repair <pr>`                                      |
| Manual/human | Read `.agents/skills/factory-spec/SKILL.md` and follow it | Read `.agents/skills/factory-run/SKILL.md` and follow it | Read `.agents/skills/factory-triage/SKILL.md` and follow it | Read `.agents/skills/factory-ci-repair/SKILL.md` and follow it | Read `.agents/skills/factory-conflict-repair/SKILL.md` and follow it |

These are agent skills/prompts, not shell commands. Do not type `/factory-run` into a terminal. The terminal commands that the workflows use are rendered in the project operating contract (`.factory/context.md` or `sfactory context`, depending on install mode).

### 3. Human review and merge

Agents never merge. A human reviews the PR, waits for required checks, and merges. `sfactory pr merge-readiness <pr>` can consolidate factory-visible approval, independent-review, Actions/required-check, isolation, risk, and lifecycle/specification-binding evidence into a read-only blocked/ready/indeterminate summary with deterministic operator guidance grouped by blockers, incomplete evidence, and warnings; `ready` is not a merge instruction or proof that merging is safe.

### 4. Clean up

After merge, `sfactory pr inspect <pr>` reports read-only cleanup guidance when GitHub metadata shows a merged factory PR whose exact head branch and commit still match a registered issue worktree. A successful `sfactory pr watch <pr>` run reports the same guidance when the PR is already merged. The guidance command is always a `worktree clean ... --dry-run` preview and never cleans anything by itself; the operator must review it and choose cleanup explicitly.

```bash
sfactory worktree clean 123
```

Useful scripting options:

```bash
sfactory worktree clean 123 --dry-run        # preview validation and planned removal actions
sfactory worktree clean 123 --if-exists
sfactory worktree clean 123 --force           # deliberate dirty-worktree removal
sfactory worktree clean 123 --delete-branch   # also delete the merged issue branch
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

Use `sfactory pr inspect <pr>`, `sfactory pr request-approval <pr>` followed by `sfactory pr approve <pr>` when exceptions require human approval, `sfactory pr verify <pr>` for dynamic verification, and `sfactory pr merge-readiness <pr>` for the read-only consolidated summary. Keep `prSetup` at `never` unless you understand that dependency installation in a PR checkout can execute PR-controlled code. Approval artifacts never override `prSetup: "never"`.

## CLI overview

The complete flag, output, error-code, and JSON reference is in [docs/cli.md](docs/cli.md).

Task-oriented onboarding guides: [first PR walkthrough](docs/first-pr-walkthrough.md), [polyglot adoption](docs/polyglot-adoption.md), and [team rollout](docs/team-rollout.md).

```text
sfactory init [options]
sfactory doctor [--json] [--workflow <issue|pr-triage>]
sfactory sync [--check] [--dry-run] [--force] [--package-scripts] [--fix-schema] [--json]
sfactory uninstall [--dry-run] [--force] [--include-config] [--json]
sfactory recover [--force] [--json]
sfactory worktree create <issue> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]
sfactory worktree create --pr <pr> [--json] [--no-fetch]
sfactory worktree clean <issue> [--dry-run] [--force] [--if-exists] [--delete-branch] [--json]
sfactory worktree clean --pr <pr> [--dry-run] [--force] [--if-exists] [--json]
sfactory worktree status <issue> [--pr] [--json]
sfactory worktree repair <issue> [--pr] [--json]
sfactory worktree list [--json]
sfactory worktree verify <issue> [--json]
sfactory worktree prune [--json]
sfactory issue inspect <issue> [--json] [--view <compact|full>]
sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]
sfactory issue overlap <issue> [--json]
sfactory issue spec-check <issue> [--json]
sfactory issue mark-ready [<issue>...] [--edit] [--all-drafts] [--select] [--limit <n>] [--full] [--dry-run] [--json]
sfactory issue transition <issue> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]
sfactory pr inspect <pr> [--json] [--detail <full|compact>]
sfactory pr record-review --issue <issue> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--critical-findings <n> --high-findings <n> --medium-findings <n> --low-findings <n>] [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]
sfactory pr request-approval <pr> [--json]
sfactory pr approve <pr>
sfactory pr verify <pr> [--json]
sfactory pr watch <pr> [--json] [--detail <full|compact>] [--timeout-seconds <n>] [--interval-seconds <n>]
sfactory pr merge-readiness <pr> [--json]
sfactory pr exec <pr> --command <command> [--json]
sfactory pr apply-risk-label <pr> [--json]
sfactory pr approvals list [--json]
sfactory pr approvals revoke <pr> [--json]
sfactory pr approvals prune [--dry-run] [--include-malformed] [--json]
sfactory pr escalations list [--json]
sfactory labels create [--dry-run] [--json]
sfactory labels check [--json] [--include-type-labels]
sfactory labels sync [--dry-run] [--json] [--include-type-labels]
sfactory port issue <number> [--json]
sfactory port pr <number> [--json]
sfactory config show [--json]
sfactory context [--json] [--section <section-id>]
sfactory skill <name>
sfactory skill list [--json]
sfactory audit verify [--json]
sfactory audit trace <run-id> [--json]
sfactory audit report [--format <md|json>] [--output <path>] [--json]
sfactory audit record --run-id <id> --step <name> --step-type <agent|guard|human> --outcome <outcome> [options] [--json]
sfactory workflow validate [--file <path>] [--json]
sfactory workflow run [--file <path>] [--issue <n>] [--run-id <id>] [--dry-run] [--intentional-failure] [--json]
```

For `worktree create`, `--no-fetch` skips only the git fetch for the base ref; it does not skip the issue metadata, strict lifecycle validation, or ownership checks required in strict mode. Explicit slug and prefix values are branch-naming inputs, not authorization or readiness evidence. Offline issue worktree creation without GitHub metadata requires a repository deliberately configured for advisory lifecycle mode. For strict mode, use the supported GitHub-backed issue workflow; do not weaken lifecycle policy to get past a validation error.

### Machine-readable output

`pr watch` allows up to 30 seconds for initially absent GitHub Actions runs to appear on the original PR head, bounded by the overall timeout. Missing checks are not evidence of passing CI. It also reads applicable required-check metadata and fails closed as indeterminate rather than treating Actions-only success as green when required non-Actions, unknown, missing, uninspectable, or incompletely paginated check evidence exists.

Automation-oriented commands accept `--json`, including `sync`, `uninstall`, `recover`, `init --yes`, `doctor`, worktree lifecycle operations, issue/PR inspection, PR execution, PR CI watching, PR merge-readiness summaries, `labels create`, `port`, `config show`, `context`, and `skill list`. Successful payloads include `schemaVersion: 1` and a stable `type` discriminator (`sfactory.*`). `context --json` exposes deterministic operating-contract sections in addition to the human markdown, and `context --section <section-id> --json` retrieves one typed `sfactory.context-section` envelope (for example exact high-risk patterns in `section.items`). `pr inspect` and `pr watch` default to additive full-detail JSON for compatibility; `--detail` requires `--json`, and `--detail compact` emits a bounded summary that preserves exact head/base commits, trust/approval state, completeness flags, provider inspectability counts, and prioritized relevant file/check samples, while `--detail full` explicitly selects the complete rows. `pr watch` also emits its typed `sfactory.pr-watch` stdout envelope for terminal CI failure, cancellation, missing checks, or timeout while exiting nonzero; `pr merge-readiness` similarly emits `sfactory.pr-merge-readiness` on stdout for blocked and indeterminate results while exiting nonzero, with additive `evidenceDomainNote` and typed per-reason `guidance` that remain operator-controlled rather than merge automation. The versioned merge-readiness envelope schema is packaged at `assets/schema/pr-merge-readiness.schema.json` and its required versus additive optional fields are documented in [docs/cli.md](docs/cli.md#sfactory-pr-merge-readiness-pr-number---json). Worktree results expose structured `nextAction` data rather than host-specific slash-command text. When `--json` is active, fatal CLI errors are written to **stderr** as a `sfactory.error` JSON envelope with `code`, `message`, and `recoveryRequired`, keeping stdout free of partial success data. Plain-text mode keeps the bracketed error-code format documented in [docs/cli.md#structured-errors](docs/cli.md#structured-errors); automation should still treat any nonzero exit as failure. Early downstream pipe closure (`EPIPE`) is benign, does not print an unhandled exception, and preserves the command's otherwise applicable exit status; other output-stream errors are not swallowed.

<details>
<summary>Complete list of structured error codes</summary>

`CONFIG_INVALID`, `CONFIG_SCHEMA_VERSION_UNSUPPORTED`, `CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED`, `MANIFEST_CORRUPT`, `JOURNAL_CORRUPT`, `SYNC_CONFLICT`, `OPERATION_IN_PROGRESS`, `RECOVERY_REQUIRED`, `EXTERNAL_TOOL_MISSING`, `GIT_VERSION_UNSUPPORTED`, `WORKTREE_STALE_METADATA`, `WORKTREE_BRANCH_EXISTS`, `PR_TRUST_REFUSED`, `CONTROL_PLANE_REFUSED`, `ISSUE_LIFECYCLE_REFUSED`, `ISSUE_OWNERSHIP_REFUSED`, `PR_APPROVAL_REQUIRED`, `ISOLATION_UNAVAILABLE`, `VERIFICATION_FAILED`, `CLI_USAGE`, `INVALID_INPUT`, `GITHUB_API_ERROR`, `GIT_OPERATION_FAILED`, `COMMAND_FAILED`, `WORKTREE_INVALID`, `SETUP_FAILED`, `PR_APPROVAL_INVALID`, and `AUDIT_CORRUPT`.

</details>

### CLI invocation in Node projects

When `package.json` is present and `sfactory` is declared as a local dependency, `init` adds a single `"factory": "sfactory"` package script alias unless `--skip-package-scripts` is used. `sync --package-scripts` performs the same conservative merge later. An existing `factory` script with a different value is reported as a conflict rather than overwritten. If the alias is already correct, `package.json` is left byte-for-byte unchanged. When no local dependency is declared, init/sync does not add the alias: the exact factory-managed alias is removed by package-script repair, while customized script values are preserved as conflicts and are not used as the canonical invocation.

The project operating contract renders one canonical CLI invocation prefix for every factory command — the `factory` package script for the detected package manager (`npm run factory --`, `pnpm factory`, `yarn factory`, or `bun run factory`) when the package is a local dependency with the alias, a package-manager exec form (`npm exec -- sfactory`, `pnpm exec`, `yarn`, `bunx`) when the package is a local dependency without the alias, or an exact-version `npx --yes sfactory@<version>` invocation when no local dependency exists. In an sfactory source checkout, where npm cannot resolve an exact `npx` package whose name and version match the checkout itself, the contract instead uses the locally built `node dist/cli.js` CLI from the repository root; run `npm run build` in a fresh checkout or after source changes. In `vendored` install mode the contract is written to `.factory/context.md`; in `linked` mode it is rendered live by `sfactory context` and injected into SessionStart hook context, with `.factory/context.md` retained as a fallback when hooks are disabled or a selected host lacks SessionStart support. Agent skills are instructed to use that prefix for every CLI command. Never use bare `npx sfactory` without an exact version pin: npm would resolve whatever the latest published version is instead of the project-pinned release.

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

The project adapter lives in `.factory/config.json`. `init` writes a minimal config containing only the fields that differ from factory defaults. A typical Node project:

```json
{
  "$schema": "./config.schema.json",
  "schemaVersion": 1,
  "agents": {
    "targets": ["devin"]
  },
  "verifyCommand": "npm run verify",
  "verificationGuidance": ["Run targeted tests for changed behavior."],
  "worktree": {
    "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }],
    "setupCommands": [
      {
        "executable": "npm",
        "args": ["ci"],
        "ifFileExists": "package-lock.json",
        "ifMissing": "node_modules"
      }
    ]
  },
  "risk": {
    "paths": ["next.config.js", "src/actions/"]
  }
}
```

`installMode` selects how managed files reach the repository. `"linked"` — auto-selected by `init` for Node projects that depend on sfactory, or forced with `init --install-mode linked` — installs only thin static shims: host hooks execute `.factory/hook.mjs`, which delegates to the installed package through Node module resolution; skill files are tiny stubs that load the authoritative prompts through `sfactory skill <name>`; the schema `$schema` reference points straight into `node_modules/sfactory`; and the operating contract is rendered live by `sfactory context` for SessionStart-capable hosts. SessionStart keeps the compact base safety rules inline but references exact high-risk patterns by count, digest, and retrieval command instead of expanding every path into each session. When hooks are disabled or a selected target does not support SessionStart (Cursor, Windsurf, or manual), linked mode still renders `.factory/context.md` as the on-disk fallback. The vendored default (omit `installMode`, or pass `--install-mode vendored`) copies the hook runtime, schema, canonical skill prompts, and context into the repository, using thin local references rather than duplicate prompt copies when multiple host skill roots are active. This suits non-Node projects, global/npx usage, and teams that want every runtime line reviewed in diffs. Switching modes later is a config edit plus `sfactory sync`; see [docs/upgrading.md](docs/upgrading.md).

When vendored hook runtime is installed, sync also maintains a marked `# BEGIN sfactory` block in the project-root `.prettierignore` containing `.factory/runtime/`. Existing entries are preserved, an equivalent pre-existing runtime ignore is not duplicated, and the block is removed when the runtime is disabled or linked mode is selected. This keeps generated compiler output out of whole-repository Prettier gates without imposing a formatting configuration. Other linters and formatters remain project-owned; add analogous exclusions where their configurations would otherwise scan generated runtime files.

Optional committed `pathScopes` can map monorepo path prefixes to scoped verification commands and additional setup commands. Commands start at the worktree root, so package selection remains explicit in the configured command. Selection is deterministic: the longest matching prefix wins for each changed file, selected scopes run once in sorted order, and the root `verifyCommand` remains the fallback when no scope matches. Scope commands use the same structured/explicit-shell forms, filtered environments, timeouts, and PR isolation policy; local machine config cannot override them. See [docs/configuration.md](docs/configuration.md#pathscopes).

`projectDocs` can distinguish required-upfront project documents from conditional documents with deterministic on-demand trigger/cue metadata. Plain-string entries remain required-upfront configuration; generated context keeps the compact cue visible without preloading the full conditional document. Object-form entries should declare `runtimeCompatibility.requiredFeatures: ["project-docs-object-form"]` so copied vendored hook runtimes can distinguish the compatibility boundary from malformed or future configuration with stable machine-readable diagnostics. See [docs/configuration.md](docs/configuration.md#projectdocs).

`$schema` points at `.factory/config.schema.json`, a synced copy of the packaged `assets/schema/factory-config.schema.json` that always matches the installed version — editor validation works offline and never needs manual edits on upgrade. In `linked` mode it points directly at the installed package schema instead (including hoisted monorepo locations). `"schemaVersion"` must be exactly `1`; unknown or obsolete fields are rejected rather than silently migrated. A separate, tightly bounded `.factory/config.local.json` overlay may override machine preferences such as layout, ports, `provider.fetch`, or the non-`none` isolation provider where the committed config makes that provider viable; it is gitignored and cannot change security or workflow policy. See [docs/configuration.md](docs/configuration.md), [docs/migration.md](docs/migration.md), and [examples/](examples/) for details.

## Upgrades, drift detection, disabling, and uninstall

Pre-1.0 minor releases may intentionally break CLI, config, generated-file, hook, skill, machine-JSON, or programmatic API compatibility. Read [docs/compatibility.md](docs/compatibility.md) and the target release notes before upgrading; exact-version pinning is the supported posture.

Managed files are versioned and hashed in `.factory/manifest.json`.

In `linked` install mode, most upgrades are just the dependency bump — hook runtime, guard rules, skill prompts, schema, and context all resolve from the installed package, so they take effect immediately:

```bash
npm install --save-dev --save-exact sfactory@<new-version>
```

No `sfactory sync` is needed unless a release adds new skills or changes host hook shapes; SessionStart hook context surfaces a one-line drift advisory in that case, and `sfactory sync` self-heals unmodified factory hook entries without `--force`.

In `vendored` mode (or when a sync is actually required):

```bash
npm install --save-dev --save-exact sfactory@<new-version>
sfactory sync --check  # preview drift; also useful in CI
sfactory sync          # update managed files after review; verifies hook wiring afterwards
sfactory sync --force  # overwrite user-modified managed files intentionally
```

Version-only manifest differences are not drift: a package upgrade whose managed content is unchanged passes `sync --check` and `doctor` without any sync. A stale recorded content hash is different: when an unchanged generated file already matches the current desired content but `.factory/manifest.json` records another hash, `sync --check` and `doctor` report the manifest as drift, and mutating `sfactory sync` refreshes only that metadata without rewriting the correct generated file.

To disable host integration while keeping the core CLI and config, edit `.factory/config.json` so `agents.targets` is empty (or rerun init with `--agents none` and `--force` after reviewing the overwrite), then run `sfactory sync`.

To remove generated integration:

```bash
sfactory uninstall --dry-run
sfactory uninstall
```

Uninstall removes generated runtime/skills/context/hook entries/factory package aliases and the managed factory instruction block. It preserves `.factory/config.json` unless `--include-config` is explicitly passed. Files not recorded in the manifest are not deleted implicitly. Customized hook entries, customized package script aliases, and unrelated files are preserved where possible; modified managed files require `--force`. Before a forced overwrite/removal of user-modified content, the original bytes are copied below `.factory/backups/`, so the factory directory may intentionally remain after uninstall to retain those backups.

Mutating sync/init/uninstall operations are serialized with a lock and write `.factory/operation-journal.json` before changing managed state. A later mutation refuses to overwrite an interrupted journal until recovery is explicit. `doctor` reports an interrupted journal. Run `sfactory recover` for instructions, inspect the checkout, then run `sfactory recover --force` to repair using conservative forced synchronization or uninstall recovery. Forced recovery preserves modified user content in backups before replacing it.

Issue and PR worktrees also record preparation provenance in `.factory/worktree-state/`: branch/base commit, copied template list, setup command list, and copy/setup completion. Use `worktree status`, `repair`, and `prune` to inspect incomplete preparation, repair stale factory-owned git metadata, or remove orphaned registrations.

## Security notes

- Keep `worktree.prSetup` at `never` unless you understand that dependency installation in a PR checkout can execute PR-controlled code.
- Issue lifecycle enforcement is strict by default. `sfactory issue mark-ready` is the interactive human approval path; agents must not mutate lifecycle labels directly.
- PR checkout is limited to trusted authors by default. Exceptions use local artifacts created by interactive `sfactory pr approve` after a `sfactory pr request-approval` escalation record; artifacts bind exact head/base commits but are local records, not portable cryptographic proof.
- PRs that modify agent instructions, hooks, rules, `.factory`/`.devin`/`.agents`/`.claude` and similar control-plane files, dependency/build control files, or CI control files are refused unless explicitly approved after human review.
- Dynamic dependency/build/test/verification execution in PR worktrees uses configured Docker/Podman/custom isolation by default. `isolation.provider: "none"` fails closed rather than executing on the host; `security.prExecutionMode: "host"` is an explicit unsafe compatibility setting.
- Tracked/relative `core.hooksPath` configurations are incompatible with PR worktree creation and fail closed. Factory-controlled PR checkout also forces a temporary empty hooks path and uses a detached HEAD.
- Use GitHub branch protection and required checks in addition to the local guard.
- Treat public issue and PR text as prompt-injection input. Maintainers should review content before approving readiness; `security.readyApprovers` can optionally enforce complete readiness-binding author login identities using case-insensitive GitHub account matching and prevent marked comments from other authors superseding an existing allowlisted binding. Introducing or changing that list does not rewrite historical bindings, so operators must re-approve open ready/in-progress issues whose binding author is absent or no longer listed; legacy in-review issues use the same renewal-only path without implementation becoming eligible again.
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
- [Agent host setup](docs/host-setup.md)
- [Manual CLI operation](docs/manual-operator.md)
- [Platform support](docs/platform-support.md)
- [Managed-file ownership](docs/ownership.md)
- [Compatibility & deprecation](docs/compatibility.md)
- [Migration](docs/migration.md)
- [Upgrading](docs/upgrading.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Security guide](docs/security.md)
- [Architecture](docs/architecture.md)
- [Programmatic API](docs/api.md)
- [Publishing](docs/publishing.md)
- [Glossary](docs/glossary.md)
- [Examples](examples/)

## Development

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
```

The repository `.npmrc` also sets `ignore-scripts=true`; the explicit flags make that hardening visible. The verification gate runs formatting, lint, typecheck, build, tests, a packed-tarball smoke test, and release preflight. See [CONTRIBUTING.md](CONTRIBUTING.md) for development expectations, [SECURITY.md](SECURITY.md) for private vulnerability reporting, [SUPPORT.md](SUPPORT.md) for support boundaries, [MAINTAINERS.md](MAINTAINERS.md) for maintainer responsibilities, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for participation expectations.

## License

MIT — see [LICENSE](LICENSE).
