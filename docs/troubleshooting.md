# Troubleshooting

## Installation and invocation

### `E404` for `sfactory@<version>`

The exact version is not published or not visible to your npm registry/account. Do not substitute another similarly named package. Use a published exact version or a reviewed source checkout built with `npm ci`, `npm run verify`, and `npm pack` as shown in the README.

### `sfactory: command not found` from `npm run factory`

The `factory` package script alias invokes the `sfactory` bin and is managed only when `sfactory` is a declared project dependency. Projects initialized in vendored/npx-only mode should not keep that bare alias; run package-script repair through the exact pinned invocation used to manage the project (for example `npx --yes sfactory@<version> sync --package-scripts`) to remove the factory-owned alias and regenerate the operating contract. Then use the exact pinned invocation shown in that contract (`.factory/context.md` or `sfactory context`):

```bash
npx --yes sfactory@<version> worktree create <issue>
```

Never use bare `npx sfactory` without an exact version pin; npm would resolve the latest published version rather than the project-pinned release. In the sfactory source checkout itself, use the repository-root-relative, locally built `node dist/cli.js` prefix shown by the regenerated contract after `npm run build`; npm cannot use exact-version `npx` for a package whose name and version match the containing checkout.

## Initialization and readiness

### `verifyCommand is empty`

`init` can succeed while readiness is incomplete. Edit `.factory/config.json` and set `verifyCommand` to the real project gate, for example `"npm run verify"`, `"make verify"`, or `"./scripts/verify"`. Then run `sfactory doctor`.

Do not rerun `init` merely to change this value: init refuses to overwrite an existing config unless `--force` is passed. Use `--force` only when intentionally reinitializing after reviewing the overwrite.

### Labels are unknown or missing

Confirm the git remote named by `provider.remote` (default `origin`) exists, `gh auth status` succeeds, and the remote points to the intended GitHub repository. Then run:

```bash
sfactory labels create --dry-run
sfactory labels create
```

Missing labels are a warning for core CLI use but block the packaged issue lifecycle.

### Doctor passes but PR triage is not ready

Doctor warnings do not affect the exit code. Check PR trust and security posture output. With the default `trusted-authors` policy, `trustedPrAuthors` must contain complete GitHub author login forms such as `app/dependabot` and, where surfaced that way, `dependabot[bot]`; casing differences are ignored because GitHub account identity is case-insensitive. Dynamic verification also requires an explicit isolation provider/image or custom runner. `isolation.provider: "none"` means dynamic PR execution is intentionally disabled, not that host execution is safe. See [configuration.md](configuration.md) and [security.md](security.md).

### Editor schema warning or stale schema

In vendored mode `.factory/config.json` normally references `./config.schema.json`, the synced copy that `sfactory sync` keeps aligned with the installed package version. In linked mode it references the installed package schema (with hoisted monorepo paths adjusted). If doctor reports that the reference is unreadable, install dependencies or run `sfactory sync` as appropriate. If it reports a mode mismatch after switching `installMode`, run:

```bash
sfactory sync --fix-schema
```

That flag deliberately edits the user-owned config reference after backup; normal sync warns but does not make that project-owned edit implicitly. A custom `$schema` reference pointing elsewhere is treated as an intentional editor choice; the factory does not warn merely because it differs, and resolution of that custom target remains the project's responsibility. Editor schema alignment is editor convenience, not runtime readiness.

### Effective config differs on one machine

Check for `.factory/config.local.json` and inspect effective provenance:

```bash
sfactory config show
```

The local overlay is gitignored and may explain different ports, worktree layout, fetch behavior, or a docker/podman/custom isolation-provider selection. It cannot explain changed security policy because policy keys are rejected. If it is invalid, fix or remove the local file; do not commit it.

## Sync, recovery, and ownership

### `SYNC_CONFLICT` or “modified after installation”

A managed file or merged project-owned value differs from factory ownership metadata. Inspect the diff first. Edit `.factory/config.json` if the desired state is configuration-driven. If replacement is deliberate, run:

```bash
sfactory sync --force
```

Modified content is backed up under `.factory/backups/` before forced replacement.

### `OPERATION_IN_PROGRESS`

Another factory mutation may be running. Confirm no matching process is active. Stale locks are detected by a later mutation; do not delete lock files while an operation may still be live.

### `RECOVERY_REQUIRED` or interrupted journal

Run:

```bash
sfactory recover
```

Inspect the checkout and journal instructions. If repair is appropriate, run `sfactory recover --force`. Forced recovery preserves modified content in backups before replacing it.

### Uninstall leftovers

Uninstall preserves `.factory/config.json` by default and may preserve backups or structurally empty merged host hook files. This is intentional conservative ownership behavior. Review files first; use `uninstall --include-config` for config backup/removal, and remove the npm dependency/global installation separately. Do not rerun `sync` after uninstall unless reinstalling.

## Platform and shell compatibility

### `GIT_VERSION_UNSUPPORTED` or worktree operations fail on old git

Software Factory requires git 2.36 or newer because worktree enumeration uses NUL-delimited `git worktree list --porcelain -z` output. Upgrade git. On Windows, use a current Git for Windows installation and ensure the same git is first on `PATH` for the shell running the CLI.

### Windows UNC path warning

cmd.exe cannot reliably use a UNC path as a current directory, and some external tools inherit that limitation. Doctor reports this as an advisory rather than a hard failure because read-only or simple operations may still work. Move the checkout to a local drive or map the UNC share to a drive letter before relying on setup commands or host hooks.

### Windows long-path warning

If checkout or generated worktree paths approach the legacy 260-character `MAX_PATH` boundary, use a shorter checkout location, enable Windows long-path support, and run:

```powershell
git config --global core.longpaths true
```

Node 22+ handles many long paths, but git and external project tools can still have independent limits.

### Setup executable works on POSIX but not Windows

Use structured `executable`/`args` where possible. Windows resolves bare commands using `PATHEXT`; `.cmd` and `.bat` shims run through cmd.exe. `.ps1` scripts are intentionally not launched implicitly. Invoke PowerShell explicitly or use a deliberate `shellCommand` after reviewing shell-dialect differences.

### A `shellCommand` behaves differently across platforms

This is expected. `shellCommand` is interpreted by `/bin/sh` on macOS/Linux and cmd.exe on Windows. Quoting, environment expansion, path separators, and command separators differ. Prefer structured executable/argv setup commands for cross-platform configuration.

## Worktrees

### `WORKTREE_BRANCH_EXISTS`

A canonical issue branch already exists. Inspect it. Continue deliberately with `--reuse-branch`, or clean/remove the branch intentionally before recreating.

If the error says the branch is already checked out in another worktree, `--reuse-branch` cannot help: one branch cannot occupy two worktrees. Inspect the listed checkout with `sfactory worktree status <issue>`; use or clean it deliberately if it is the intended factory worktree, otherwise switch it back or remove that registration.

### Stale metadata or preparation incomplete

Run `sfactory worktree status <issue>` or `sfactory worktree status <pr> --pr`. Use `repair` when factory-owned git metadata or preparation state is stale. Use `prune` to remove orphaned registrations after manually deleting worktrees.

An issue title or type-label edit by itself does not make an existing issue worktree stale: reuse keeps the branch recorded during factory preparation. Cleanup/recreation is not the first response merely because the current metadata would derive a different branch name. A branch that conflicts with preparation provenance, belongs to another issue, or is otherwise ambiguous is still refused; inspect the branch and ownership state before any clean or repair operation. Missing or unreadable preparation provenance is ambiguous too: automatic reuse fails closed, and `worktree repair` is the explicit recovery path after confirming that the registered directory is the intended issue worktree.

### Worktree status diagnostics

`worktree status --json` returns a `diagnostics` array alongside `issues` and `warnings`. Commands are suggestions for the operator; the tool never repairs, cleans, or deletes anything automatically.

| Code                              | Severity | Suggested action                                                                                      |
| --------------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `WORKTREE_DIRECTORY_MISSING`      | issue    | Confirm no work needs preservation, then `worktree repair` (this worktree) or `worktree prune` (all). |
| `WORKTREE_NOT_REGISTERED`         | issue    | Inspect the directory and `git worktree list` manually; do not delete until confirmed.                |
| `WORKTREE_PRUNABLE`               | issue    | Confirm the directory is intentionally gone, then `worktree repair` or `worktree prune`.              |
| `WORKTREE_LOCKED`                 | warning  | Inspect why git locked it; locks are not removed automatically.                                       |
| `WORKTREE_PREPARATION_MISSING`    | issue    | Inspect manually; `worktree repair` only after confirming the directory is the intended worktree.     |
| `WORKTREE_PREPARATION_INCOMPLETE` | issue    | `worktree repair`; avoid `clean` unless nothing needs preserving.                                     |
| `WORKTREE_DIRTY`                  | warning  | Inspect, commit, or preserve changes before any forced clean.                                         |
| `WORKTREE_BRANCH_MISMATCH`        | issue    | Inspect the branch and `issue inspect` ownership; do not delete state.                                |
| `WORKTREE_HEAD_MOVED`             | warning  | HEAD is not a fast-forward of the recorded preparation OID; inspect for a reset, amend, or rebase.    |

### Factory PR has a merge conflict

A conflicted factory-owned PR is not a `factory-ci-repair` case unless hosted Actions checks are also failing. Use the `factory-conflict-repair` workflow from the trusted primary checkout. It first proves ownership, lifecycle/ready-binding continuity, exactly one matching registered issue worktree, a clean worktree, and remote-head continuity; then it inspects upstream semantic changes before merging. Do not resolve by force-pushing, rebasing, pushing the base branch, deleting dirty worktree content, direct lifecycle-label mutation, or opening the PR worktree as a new agent project root. If ownership continuity or upstream semantics are unclear, stop and involve the human operator. See [workflow.md](workflow.md#github-hosted-ci-watch-and-bounded-repair).

### `PR_TRUST_REFUSED`

The PR author is not in `trustedPrAuthors`, or PR checkout is disabled. This is fail-closed behavior. Review `sfactory pr inspect <pr>` as a human. If the exception is intentional, run `sfactory pr request-approval <pr>` and then interactive `sfactory pr approve <pr>` before retrying checkout. Approval binds the exact current head/base commits. `prCheckout: "never"` cannot be overridden.

### `CONTROL_PLANE_REFUSED`

The PR changes agent instructions, hooks/rules/MCP settings, factory configuration, dependency/build control files, CI control files, or related control-plane content — possibly through a rename. Review `sfactory pr inspect <pr>` and the diff as a human. If the exact head/base revision is intentionally accepted, run `sfactory pr request-approval <pr>` and then interactive `sfactory pr approve <pr>` to write a local approval artifact. Incomplete changed-file metadata also fails closed because control-plane changes cannot be ruled out.

### `PR_APPROVAL_REQUIRED`

No valid local approval artifact covers the required exception for the exact PR head/base commits, PR metadata changed while checkout was being prepared, or `pr approve` ran without a matching fresh `.factory/escalations/` record. Re-run `pr inspect`; if the new revision is still intentional, run `pr request-approval` and then interactive `pr approve` again. In `host` execution mode with `any-author` checkout, an untrusted author also needs the `untrusted` exception before `pr verify` or `pr exec`; this closes the former gap where checkout permission could be mistaken for host execution authorization. Do not edit `.factory/approvals/` manually. Agents must never create or alter approval artifacts.

If doctor says artifacts are older than 7 days, they are expired rather than merely stale. Preview cleanup with `sfactory pr approvals prune --dry-run`, then prune intentionally or re-approve current PR revisions.

### `ISSUE_LIFECYCLE_REFUSED`

The issue does not have valid strict lifecycle metadata: it may have zero or multiple lifecycle labels, be in `factory:draft`/`factory:in-review`/`factory:needs-human`/`factory:failed`, lack a recorded `factory:ready` labeling event, have a digest-binding author outside `security.readyApprovers`, or have a missing, malformed, stale, unproven, or mismatched ready specification digest binding. Inspect with:

```bash
sfactory issue inspect <issue>
```

Refine underspecified work through `factory-spec`. Human readiness approval and digest renewal use interactive `issue mark-ready`; existing `factory:ready` and `factory:in-progress` issues can be re-approved after human review without rolling back lifecycle state, and a legacy `factory:in-review` issue can have its binding renewed while remaining in review and implementation-ineligible. Deterministic escalation/claim/review transitions use `issue transition`. Do not repair lifecycle state or ready-binding comments by direct `gh` label/comment mutation from an agent session.

### `ISSUE_OWNERSHIP_REFUSED`

The requested claim or strict issue-worktree creation/reuse conflicts with visible ownership metadata: the issue may have no recorded implementation owner yet, be owned by another actor/session, be legacy `factory:in-progress` without any owner, be ambiguous because the newest marked comment is malformed, or be unknown because comment history/API visibility cannot be proven. Start with read-only inspection:

```bash
sfactory issue inspect <issue>
sfactory worktree status <issue>   # when a local worktree is present
```

If the issue is eligible but simply has no owner yet, use `--claim fresh`. If continuity matches and you are continuing the same interrupted implementation run, use `--claim resume`. Remember that the local mirror is checkout-local rather than host-process identity: another simultaneous session sharing the same GitHub account and checkout can also match it, so coordinate manually when stronger separation matters. If the former owner is unavailable or the legacy/unowned state is intentional to take over, use `sfactory issue transition <issue> --to factory:in-progress --claim takeover` only after the handoff is deliberate. Takeover writes a new ownership comment; it does not discard dirty worktree content, rewrite branches, or change readiness approval. Do not edit GitHub ownership comments or `.factory/issue-ownership/` mirrors to force continuity. If ownership remains unknown because permissions or GitHub visibility are broken, restore visibility before claiming.

### `ISOLATION_UNAVAILABLE`

Dynamic PR execution was requested while `isolation.provider` is `none`, incomplete, or its configured runner executable/image is unavailable. This is intentional fail-closed behavior. Configure Docker/Podman with an explicit trusted image or configure a custom runner. Do not bypass this by running dependency/build/test commands directly inside a PR worktree. `security.prExecutionMode: "host"` is an explicit unsafe compatibility setting, not a repair.

### `VERIFICATION_FAILED`

The configured command ran but exited nonzero, timed out, or terminated abnormally. Read the bounded stdout/stderr tails in the human or JSON verification report; the fatal error intentionally does not repeat them. For PR verification, confirm evidence came from the intended isolated runner (`mode`, `runner`, command, cwd). Fix the root cause; do not weaken tests or switch to host execution merely to obtain a pass.

## Agent hosts

### Hook files exist but the host does not enforce them

`doctor` validates generated files and directly probes the mode-appropriate hook entrypoint (`.factory/runtime/hooks/host-hook.js` or `.factory/hook.mjs` in linked mode), including a negative-path protected-command denial probe; it cannot prove a host application loaded its hook configuration. Check workspace trust, host-specific enablement, and generated paths using [host-setup.md](host-setup.md). Beta hosts require live validation.

### Sync reports a modified or unrecognized factory hook entry

The entry is factory-shaped but matches neither the exact shape generated by the installed package nor the fingerprint `.factory/manifest.json` recorded when it was generated. Unmodified output from older releases upgrades cleanly; reaching this conflict means the entry was edited after generation or came from a forked implementation. Inspect the hook file before using `sync --force`; force replaces the factory-shaped entry and sync-layer backups preserve prior content. To preserve customization, move it to a separate non-factory hook command or entry.

### Guard blocks every shell command after a host change

Malformed hook payloads fail closed intentionally. Re-run `sfactory sync`, inspect the host hook file, and run `sfactory doctor`. If necessary disable hooks with `--no-agent-hooks` or `agents.hooks: false` until the adapter is fixed.

### Guard denies commands outside any git repository

The guard fails closed for every shell command whose working directory is not inside a git repository, because it cannot resolve the trusted primary checkout that its path-sensitive policies depend on. This is deliberate: fail-open would let an agent escape all protection by `cd`-ing into a scratch directory. Run commands from inside the checkout; genuinely repo-independent scratch work belongs outside the guarded agent session.

### Guard reports vendored runtime/config compatibility skew

A vendored hook runtime can be older than the trusted primary checkout configuration it is asked to validate. Current vendored worktree entrypoints delegate evaluation to the trusted primary runtime when vendored runtime package versions differ or the local runtime cannot parse project configuration (including compatibility skew), but legacy copies created before this routing may fail closed while parsing newer additive input such as object-form `projectDocs`. Compatibility diagnostics carry stable `sfactory-config-compatibility=<kind>` markers based on `runtimeCompatibility.requiredFeatures` and structural config evidence; `legacy-project-docs-boundary` identifies the known object-form boundary, while `unsupported-runtime-feature` identifies a declared feature the copied runtime does not understand. Independently malformed configuration still receives ordinary repair guidance rather than skew guidance. Runtime copies created before this classification contract cannot interpret the marker and simply fail closed.

When the guard reports likely runtime/config compatibility skew, do not hand-edit `.factory/runtime/`, disable hooks, bypass ownership inspection, or start a merge merely to inspect the worktree.

A human operator should run factory-managed sync and validation from the trusted primary checkout with the exact CLI prefix shown in the project operating contract:

```bash
sfactory --cwd <issue-worktree> sync
sfactory --cwd <issue-worktree> doctor
```

The commands above are schematic. Hook and doctor recovery output renders exact copyable commands for the supported operator shell forms: a POSIX shell form (bash, zsh, or sh) on macOS/Linux, and separate PowerShell and Command Prompt (cmd) forms on Windows because the executing shell cannot be detected reliably. Use the rendered command for the shell you open rather than adapting quoting by hand. The sync command writes factory-managed files in the target worktree but does not execute dependency installation, build, test, setup, or arbitrary repository-controlled code. If sync reports conflicts or config validation still fails, stop and inspect the reported files; use `--force` only after a human determines that the managed-file conflicts should be overwritten. After successful recovery, restart the interrupted workflow's ownership, continuity, conflict-state, and upstream inspection from the beginning.

### Generated host hook runtime does not resolve

Devin, Gemini, Cursor, and Windsurf hooks intentionally use a relative command (`node .factory/runtime/hooks/host-hook.js ...` in vendored mode, `node .factory/hook.mjs ...` in linked mode). The host must execute hooks from the project root and `node` must be on `PATH`. In a vendored factory worktree, that entrypoint delegates evaluation to the trusted primary checkout runtime when vendored runtime package versions differ or the local runtime cannot parse project configuration (including compatibility skew); failure to load the trusted primary runtime fails closed for guard evaluation. Open the project root rather than a parent/child directory, sync again, and validate the hook live. Codex uses git metadata instead; on Windows its generated command is PowerShell-specific and cmd execution is unsupported.

In linked mode, guard denials whose operator message says the `sfactory` package cannot be loaded mean the shim could not resolve the package — either locally or from the trusted primary checkout, which it locates through git metadata as a fallback (this covers factory worktrees, which are siblings of the primary checkout and cannot see its `node_modules` through ordinary resolution). The shim fails closed intentionally. Run `npm install` in the primary checkout; in monorepos the package must be resolvable through the checkout's `node_modules` chain. The primary-checkout fallback requires `git` on `PATH` and a worktree layout whose git metadata is intact.
