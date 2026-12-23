# Changelog

## 0.3.0 — Unreleased

### Breaking

- moving an issue to `factory:in-progress` now requires an explicit `--claim fresh`, `--claim resume`, or `--claim takeover` mode, and strict issue-worktree creation/reuse requires recorded ownership whose continuity matches the current actor/checkout.

### Migration required

- update lifecycle automation to run read-only `sfactory issue inspect <issue>` and choose the appropriate claim mode before transitioning to `factory:in-progress` or creating its worktree. Use `fresh` for eligible unowned work, `resume` only when continuing the same interrupted run with matching continuity, and deliberate `takeover` for legacy unowned or unavailable-owner handoffs.

### Added

- issue implementation ownership and explicit handoff semantics: `sfactory issue inspect` now reports read-only shared ownership state, actor/session continuity, legacy unowned in-progress state, and matching local issue-worktree availability; moving to `factory:in-progress` requires explicit `--claim fresh`, `--claim resume`, or `--claim takeover`. Fresh/takeover claims are recorded as marked GitHub issue comments with a gitignored local continuity mirror, strict worktree creation/reuse requires matching ownership and refuses unclaimed, mismatched, ambiguous, or unknown ownership with `ISSUE_OWNERSHIP_REFUSED`, and the documented recovery path preserves dirty worktree content rather than discarding or rewriting it. Ownership is documented as cooperative coordination metadata rather than approval, authorization, distributed leasing, or repository-wide mutual exclusion.
- `sfactory pr watch <pr-number> [--json] [--timeout-seconds <n>] [--interval-seconds <n>]`, a read-only bounded GitHub Actions watcher pinned to the exact PR head SHA with a schema-versioned `sfactory.pr-watch` machine envelope, exact run/job identifiers and URLs, deterministic missing/timeout/indeterminate outcomes, and conservative success semantics.
- `factory-ci-repair` prompt workflow for ownership-checked bounded repair of failing factory PR CI in the original issue worktree, including log-evidence trust rules, failure classification, repair-budget exhaustion, and deterministic lifecycle escalation.
- merged factory PR cleanup guidance in `sfactory pr inspect` (and in successful `sfactory pr watch` output when the PR is already merged): exact branch/head matching identifies the registered issue worktree, the machine/human output includes a `wouldDeleteBranch` dry-run preview, and the only rendered cleanup command is operator-run `worktree clean ... --dry-run`, with no lifecycle-label or worktree mutation.

### Fixed

- `sfactory pr watch` now gives initially absent GitHub Actions runs up to 30 seconds to appear on the pinned PR head, within the overall timeout. Missing checks still exit nonzero.
- the `"factory": "sfactory"` package script alias is now managed only when `sfactory` is a declared local dependency. Init/sync no longer create an alias that cannot resolve in vendored/npx-only projects; package-script repair removes the exact factory-owned bare alias there while preserving customized script values as conflicts. Projects without a local dependency render an exact-version `npx --yes sfactory@<version>` CLI prefix instead of assuming a global binary (or the locally built `node dist/cli.js` prefix in an sfactory source checkout), and vendored hook runtime metadata carries the generating package version so hook-issued repair guidance uses the same pinned form. Because that prefix is intentionally version-pinned, upgrading the package used for a no-local-install project regenerates `.factory/context.md` even when other managed content is unchanged.
- vendored installations maintain a marked `.prettierignore` block excluding `.factory/runtime/`, preserving project-owned entries while preventing copied compiler output from failing whole-repository Prettier gates independent of consumer formatting settings.
- failure-tolerant external command probes on Windows now treat an executable missing from `PATH` as unavailable instead of throwing `EXTERNAL_TOOL_MISSING`; interactive advanced `init` skips missing Docker/Podman providers as intended.

## 0.2.0 — 2026-12-21

### Security

- local machine overrides are bounded to non-policy preferences: `.factory/config.local.json` is gitignored, rejects security/workflow/agent/verification keys and `isolation.provider: "none"`, refuses symlinked local-config paths, revalidates cross-field constraints after merging, and is reported with provenance by `sfactory config show` and `doctor`; sync/uninstall continue to use committed base config so local preferences cannot create repository drift;
- verification-specific environment forwarding is explicit through `verify.passEnv` rather than implicit inheritance, and doctor warns when configured names look secret-like;
- managed setup and verification process supervision now runs through a static packaged Node helper instead of dynamically evaluated embedded script text, reducing dynamic-code analysis surface; timeout escalation now remains active long enough to kill POSIX process-group descendants that ignore `SIGTERM` after the direct child exits, and bounded output capture preserves UTF-8 characters split across pipe chunks;
- Windows bare executable resolution no longer searches the process current directory before `PATH` for `git`, `gh`, container runtimes, or setup-command executables, so executables committed into an untrusted worktree cannot hijack trusted tool invocations; empty `PATH` entries are ignored, and repo-local Windows setup scripts must use explicit relative spellings such as `./setup.bat` (matching POSIX);
- control-plane detection now covers package-manager/toolchain configuration (`.npmrc`, `.yarnrc`, `.pnpmrc`, `.bunfig.toml`, `.cargo/`, mise/direnv), build-system control files (Bazel, CMake, Meson, `build.rs`, `Rakefile`), `.mcp.json`, `.gitmodules`, `.gitattributes`, root/docs `CODEOWNERS`, additional agent instruction/rules files, and `.github/instructions`/`prompts`/`agents` content — PRs touching these paths require explicit operator approval;
- the exec guard parses `gh api` field/input flags accurately (including their implicit POST semantics), recognizes attached `git -C`/`--work-tree`/`--git-dir` redirection, modern `git config set` and `-f` forms of persistent `core.hooksPath` writes, current-branch push synonyms (`@`, `HEAD:HEAD`, and cross forms), globbed catastrophic removal targets (`~/*`, `./*`, `*`), and shell-script or path-qualified executable invocation inside recognized factory PR worktrees;
- the guard refuses direct `sfactory pr exec` invocation in host-execution projects and recursively inspects isolated-mode `--command` payloads, and host-mode `pr verify`/`pr exec` now requires a valid `untrusted` approval artifact for `any-author` projects when the PR author is untrusted;
- container isolation forces the unprivileged `65534:65534` user (with `HOME=/factory-tmp`) when no host identity can be mapped (Windows or POSIX root), pins `--memory-swap` to the memory limit, masks the worktree `.git` path with a neutral placeholder rather than a copy of host gitfile content, and substitutes custom-runner `{worktree}`/`{command}` placeholders in a single pass so a crafted path cannot inject command text;
- after every `pr verify`/`pr exec` the host PR worktree is compared against its pre-execution `git status` snapshot and fails closed when tracked files were mutated or new non-ignored files appeared; dirty PR worktrees are never reused and must be cleaned and recreated;
- PR checkout is staged in a private temporary worktree and the operator-visible worktree is created only at the verified immutable commit after HEAD and fresh server metadata confirm the approved revision, closing the checkout time-of-check/time-of-use race; checkout git operations additionally neutralize smudge/clean filter drivers, disable git-lfs smudging through `GIT_LFS_SKIP_SMUDGE` (long-running process filters cannot be emptied without breaking checkouts for repositories that use them), suppress recursive submodule fetch, fsmonitor hooks, and the `ext::` transport;
- the guard fails closed on shell payloads nested deeper than the analysis limit, treats any shell interpreter invocation without an analyzable `-c` payload inside a factory PR worktree as script execution (closing piped/redirected stdin script evasions such as `cat script | sh`), blocks bare extension-bearing Windows executable invocations (`evil.bat`, `evil.exe`) that resolve cwd-first inside PR worktrees, resolves absolute script paths against the worktree root rather than the current directory, and recognizes `sfactory pr exec` through `pnpm`/`yarn`/`bunx` launchers and launcher-flag-heavy invocations;
- generated Codex hook commands strip repository-directing `GIT_*` variables before resolving the trusted runtime through `git rev-parse`, closing the ambient-environment redirection path;
- approval artifacts expire 7 days after their recorded approval time and are only trusted when the containment path is free of symlinks, directory/file permissions are owner-only on POSIX, and the filename matches the artifact digest; `doctor` reports each hygiene violation, existing artifacts older than 7 days require re-approval, and approval listing/revocation/pruning refuses symlinked containment rather than following it outside the checkout;
- uninstall and manifest validation no longer follow symlinked `.factory` parents or accept Windows drive-letter manifest paths, setup-command `ifFileExists`/`ifMissing` gates fail closed on symlinked paths, and output redaction now covers full PEM private-key blocks (including truncated bodies), URL basic-auth passwords, and quoted multiword secret values.

### Added

- `verify.timeoutSeconds` and `verify.passEnv` configuration for canonical verification, plus `isolation.tmpfsSize` bounding generated noexec container temporary filesystems;
- bounded gitignored `.factory/config.local.json` machine overrides with packaged main/local JSON schemas, editor schema references, strict validation, effective-config provenance, and `sfactory config show [--json]`;
- `sfactory pr approvals prune [--dry-run] [--include-malformed] [--json]` for clean removal of expired approval artifacts, with doctor remediation and conservative malformed-artifact handling;
- negative-path hook probes in `doctor` and post-sync verification that validate each host adapter's actual protected-command denial wire format in addition to benign-command execution;
- CLI automation parity: `--json` for `sync`, `uninstall`, `recover`, `init --yes`, `labels create`, and `port`, plus stderr `sfactory.error` envelopes for fatal errors whenever `--json` is active; command-specific conflict or drift results remain typed stdout report payloads rather than error envelopes;
- `sfactory worktree clean --dry-run` planned-action previews (including `wouldDeleteBranch` and the same registration/lock validation as mutation) and `sfactory sync --fix-schema` for deliberate project-owned `$schema` reference reconciliation after install-mode changes;
- `labels check/sync --include-type-labels`; by default only factory lifecycle labels and the configured risk label are exact-managed, while stock `bug`/`enhancement`/`maintenance` labels are existence-only;
- linked-mode `.factory/context.md` fallback rendering when hooks are disabled or a selected host lacks SessionStart support (`cursor`, `windsurf`, or `manual`);
- categorized `pr inspect` control-plane output grouping CI/agent control, build/dependency control, and repository configuration, with explicit next-step approval remediation;
- task-oriented onboarding guides: [first PR walkthrough](docs/first-pr-walkthrough.md), [polyglot adoption](docs/polyglot-adoption.md), and [team rollout](docs/team-rollout.md);
- `installMode` configuration (`"linked" | "vendored"`, defaulting to vendored when omitted) with `sfactory init --install-mode` and automatic linked-mode selection for Node projects that depend on sfactory. Linked mode installs only thin static shims — a version-agnostic `.factory/hook.mjs` delegating host hooks to the new `sfactory/hook` package export, skill stubs that load authoritative prompts through `sfactory skill <name>`, a `$schema` reference into `node_modules`, and live operating-contract rendering — so routine upgrades ship through `npm install` without `sfactory sync`.
- `sfactory context [--json]` command rendering the project operating contract live from `.factory/config.json` (`sfactory.context` JSON envelope), plus dynamic operating-contract injection into SessionStart hook context in linked mode.
- `sfactory skill <name>` and `sfactory skill list [--json]` commands printing authoritative skill prompts from the installed package (`sfactory.skill-list` JSON envelope).
- self-healing host hook upgrades: `.factory/manifest.json` records SHA-256 fingerprints of generated hook entries, and sync recognizes both recorded fingerprints and exact cross-mode canonical shapes, so unmodified factory hooks upgrade cleanly without `--force` while user-modified entries still fail closed.
- lightweight structural drift advisory in SessionStart hook context that points at `sync` only when hook entrypoints or skill files genuinely require it.
- post-sync hook verification: a mutating `sfactory sync` now probes configured host hooks end to end and fails with actionable guidance when guard wiring is broken (for example, linked mode before `npm install`).
- the linked-mode hook shim resolves `sfactory/hook` from the trusted primary checkout (located through git metadata) when ordinary resolution fails, so hooks in factory worktrees keep working before dependencies are installed inside the worktree; the shim is a packaged asset (`assets/hook-shim.mjs`) rather than generated template text. The shim's git subprocess sanitizes ambient `GIT_*` variables exactly like core git execution, so an untrusted session environment cannot redirect primary-checkout discovery toward attacker-controlled hook code.
- `sfactory doctor` adoption and resolution guidance: vendored Node projects that depend on sfactory see an informational linked-mode hint, and linked `$schema` references that miss because of monorepo hoisting are reported with the corrected reference for the actual install location; `sfactory init` writes the hoisting-aware reference when the package is already installed.
- positional CLI arguments are now validated: commands that accept none (for example `sfactory sync`, `sfactory doctor`, `sfactory context`) reject strays instead of silently ignoring them, numbered subcommands (`worktree`, `issue`, `pr`, `port`) reject excess trailing positionals, and action-specific flags such as `--dry-run` are rejected rather than ignored on `pr approvals list`/`revoke` — validation errors show only the offending command's help.

### Changed

- `doctor` now uses explicit `ok`/`info`/`warn`/`fail` levels with remediation text and a summary count; external merge enforcement, external CI, optional unused PR-triage posture, and adoption hints are informational rather than warnings, and new checks cover verification environment risk, local config overlays, and schema-reference mode mismatches (custom non-factory `$schema` references are treated as intentional editor choice);
- `init` detects more canonical verification entrypoints (verify/check/ci package scripts, Make/Just targets, and verify scripts), surfaces broader polyglot candidates as suggestions without silently selecting them, explains install-mode selection, supports optional label creation handoff, reports dry-run JSON readiness from the planned config rather than unrelated current-checkout doctor noise, and keeps advanced readiness/isolation choices out of the minimal path;
- `worktree status` no longer acquires the factory mutation lock for a read-only inspection, `labels check` diagnostics use stderr, install-mode detection accounts for hoisted monorepo `node_modules`, worktree creation cleanup/context guidance uses the project-specific CLI prefix and mode-appropriate operating contract, and generated setup guidance avoids POSIX-only copy instructions;
- content-based drift detection: `.factory/context.md` no longer embeds the generating package version, version-only manifest differences are not treated as drift, and doctor provenance is content-aware — package upgrades whose managed content is unchanged no longer require a sync.
- workflow skill prompts and the generated AGENTS.md block refer to the mode-neutral project operating contract instead of only `.factory/context.md`.

## 0.1.0 — 2026-12-19

Initial public release.

Software Factory is a human-in-the-loop issue-to-PR harness for coding agents: structured specifications, isolated git worktrees, deterministic verification gates, independent review, and mechanical guardrails. This release establishes the public CLI, configuration format, generated-file contract, and skill workflow surface.

### Security

- the exec guard recognizes common nested shell payloads, dangerous GraphQL mutation names, GitHub API mutation endpoints including `git/refs` branch mutations, repository lifecycle operations, lifecycle-label mutation, catastrophic recursive removal shapes, base-branch deletion/rename/force-update forms, `core.hooksPath` redirection, forced `git clean`/`git reset --hard` work destruction, conservative credential-file access shapes, and recognized dynamic execution inside factory PR worktrees — documented as accident prevention, not a sandbox;
- factory git child processes never inherit ambient `GIT_*` environment variables, so repository discovery and git configuration cannot be redirected through an agent-controlled shell environment;
- PR checkout-controlled git hooks fail closed; factory-controlled checkout forces a temporary empty hooks path and uses a detached HEAD;
- approval artifacts are local integrity-checked operator records; agents are instructed never to create, modify, or delete them, and doctor reports approval-artifact hygiene problems;
- init never silently enables detected env copying or dependency setup; positive opt-in flags are required;
- setup commands use structured `executable`/`args` form with bounded timeouts, filtered child-process environments, explicit `passEnv`, and sanitized truncated failure output;
- CI/publish workflows use least-privilege permissions, pinned actions, release environment protection, canonical tag/version/lockfile/changelog validation, exact-artifact smoke testing, split build/staging privileges, npm staged publishing, SBOM generation, and artifact attestation.

### Added

- `sfactory` CLI: `init`, `doctor`, `sync`, `uninstall`, `recover`, `worktree` (create/clean/status/repair/list/verify/prune, with `--pr` for PR worktrees), `issue` (inspect/list/mark-ready/transition), `pr` (inspect/approve/verify/exec/apply-risk-label/approvals), `labels` (create/check/sync), and `port` commands, with machine-readable `--json` output, structured error codes, and command-scoped `--help`;
- strict `schemaVersion: 1` `.factory/config.json` with hard failure for unknown or obsolete fields, plus a locally synced `.factory/config.schema.json` for offline editor validation that always matches the installed version;
- isolated issue and PR git worktree lifecycle, including canonical issue-worktree verification and isolated PR verification/command execution;
- strict issue lifecycle enforcement: exactly one lifecycle label (`factory:draft` → `factory:ready` → `factory:in-progress` → `factory:in-review` → human merge, plus `factory:needs-human`), a recorded `factory:ready` labeling event before implementation, and interactive human `issue mark-ready` approval; optional `security.readyApprovers` enforces complete ready-label actor login identities;
- PR trust model: checkout limited to complete trusted author login forms matched case-insensitively, rename-aware control-plane detection over paginated changed-file metadata, fail-closed handling of incomplete metadata, and local interactive approval artifacts bound to exact head/base commits as the only exception mechanism;
- dynamic dependency/build/test/verification execution in PR worktrees is fail-closed by default and runs through explicitly configured Docker, Podman, or custom isolation with filtered environments, resource limits, and stable-head verification evidence;
- Devin `PreToolUse` exec guard and `SessionStart` context hook, plus beta host-hook adapters for Claude Code, Codex, Cursor, Windsurf Cascade, and Gemini CLI, driven by codec-based wire formats with contract-tested coverage;
- managed sync, drift detection, target disablement, and uninstall support for runtime files, factory skills, host hooks, and the AGENTS.md block, with provenance tracked in `.factory/manifest.json` and backups before forced replacement of user-modified content;
- `/factory-spec`, `/factory-run`, `/factory-triage`, and `/factory-review` skills rendered per host, with a canonical CLI invocation prefix in generated `.factory/context.md`;
- observability commands: `worktree list`, `issue list`, `pr approvals list`/`revoke`, and `labels check`/`sync`;
- interactive `init` with agent-host auto-detection, package-manager-aware verification/setup detection, minimal generated config, and an `--advanced` tier for isolation and git-hook prompts;
- grouped `doctor` output covering environment, configuration, managed files and hooks, security posture, and GitHub readiness;
- a narrow pre-1.0 programmatic root API limited to documented CLI-support operations and types;
- canonical compatibility, deprecation, migration, publishing, contributor, support, maintainer, conduct, and security documentation;
- root and packaged issue/PR intake templates that dogfood the factory lifecycle, plus a `maintenance` type label for bounded maintenance and dependency work.

Requirements: Node.js 22.14 or newer; git 2.36 or newer; GitHub CLI (`gh`) for GitHub-backed workflows.

Pre-1.0 minor releases may intentionally break CLI, config, generated-file, hook, skill, machine-JSON, or programmatic API compatibility. Exact-version pinning is the supported consumer posture; see [docs/compatibility.md](docs/compatibility.md).
