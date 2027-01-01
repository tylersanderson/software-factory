# Configuration reference

Software Factory uses `.factory/config.json` as the thin project adapter. The file is project-owned and committed. Run `sfactory sync` after changing it so generated context and managed assets reflect the change. A tightly scoped, gitignored `.factory/config.local.json` overlay can carry machine-specific preferences without changing the committed workflow contract; see [Local machine overrides](#local-machine-overrides).

## Minimal example

```json
{
  "schemaVersion": 1,
  "baseBranch": "main",
  "verifyCommand": "npm run verify"
}
```

Missing optional fields use safe defaults. `verifyCommand` is required by `doctor` for a project to be considered ready; there is no useful universal default. Configure the real project gate during init or edit the config before expecting a green readiness result. See [troubleshooting.md](troubleshooting.md) if doctor reports an empty command.

## Fields

### Config versioning

`.factory/config.json` requires exactly `"schemaVersion": 1`. The version field exists so format evolution produces controlled, actionable errors instead of uncertain interpretation; it is not a compatibility promise — missing, non-integer, and future versions all fail closed with migration guidance, and no automatic migration exists. Unknown or obsolete fields are rejected rather than silently ignored, because silently dropping security-relevant configuration is unsafe. The optional `$schema` reference points to `.factory/config.schema.json`, a synced copy of the packaged schema that always matches the installed version; editor validation works offline and never needs manual edits on upgrade. In `linked` install mode the reference instead points directly at the installed package schema (normally `../node_modules/sfactory/assets/schema/factory-config.schema.json`, with hoisted monorepo paths corrected as needed), so editor validation follows `npm install` updates with no sync at all. `sfactory sync --fix-schema` updates the user-owned reference explicitly after a mode transition. Note that `schemaVersion` does not make older installed packages understand newer fields: older binaries reject unknown fields regardless. Within one schema version, additive input forms must either remain parseable by supported vendored hook runtimes or carry an explicit runtime compatibility boundary under [compatibility.md](compatibility.md).

### `runtimeCompatibility.requiredFeatures`

Default: `[]`

`runtimeCompatibility` declares machine-readable additive configuration input features that vendored hook runtimes must understand. It is validation and diagnostic metadata only: it never weakens fail-closed config validation, never makes an unsupported runtime parse the input, and is not a permission or trust boundary.

The currently defined feature is:

- `project-docs-object-form` — the committed input uses object-form `projectDocs` entries that hook runtimes from before conditional project-document support reject.

- `security-approved-models` — the committed input sets `security.approvedModels`, which older runtimes reject as an unknown key.
- `security-extended-hooks` — the committed input sets `security.extendedHooks`, which older runtimes reject as an unknown key.

When a future release admits additive input that supported older vendored hook runtimes cannot parse, that release must also define a feature identifier here and document its compatibility boundary. Unknown identifiers fail closed with `CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED`, which tells operators to upgrade sfactory or correct the declaration. Hook runtime diagnostics use the committed declaration plus structural config evidence to emit stable `sfactory-config-compatibility=<kind>` classification markers instead of depending on one parser-message substring. Runtimes copied before this classification contract cannot use the marker; see [compatibility.md](compatibility.md#vendored-hook-runtime-input-compatibility) for the legacy limitation.

### `agents.targets`, `agents.hooks`, `agents.skills`, and `agents.instructions`

Defaults: `targets: ["devin"]`, all integration booleans `true`

Selects which host integrations `sync` installs:

```json
{
  "agents": {
    "targets": ["devin", "claude", "manual"],
    "hooks": true,
    "skills": true,
    "instructions": true
  }
}
```

Supported targets are `devin`, `claude`, `codex`, `cursor`, `windsurf`, `gemini`, and `manual`. Non-Devin host adapters are beta. Use an empty target array for a core-CLI-only installation:

```json
{ "agents": { "targets": [] } }
```

- `hooks` controls host-specific mechanical shell guard hooks;
- `skills` controls factory skill and host command/workflow installation;
- `instructions` controls the managed factory block in `AGENTS.md`;
- `.factory/context.md` remains generated in vendored mode. In linked mode it is generated when hooks are disabled or at least one selected target lacks stable SessionStart support (`cursor`, `windsurf`, or `manual`); otherwise the operating contract is live through `sfactory context` and SessionStart injection.

### `provider.type`, `provider.remote`, and `provider.fetch`

Defaults: `type: "github"`, `remote: "origin"`, `fetch: true`

GitHub is the only implemented issue/PR provider in this release. `remote` selects the git remote used when refreshing the base branch; when that remote URL is a parseable GitHub URL, issue/label/PR `gh` calls also use it as an explicit `--repo` selector instead of relying on GitHub CLI remote-resolution heuristics. `fetch: false` disables that network operation; the CLI also supports per-command `--no-fetch` for issue and PR worktree creation.

### `layout.worktreeParent`, `layout.issueName`, and `layout.prName`

Defaults:

```json
{
  "layout": {
    "worktreeParent": "..",
    "issueName": "{repo}-wt-{number}",
    "prName": "{repo}-wt-pr-{number}"
  }
}
```

`worktreeParent` is a relative POSIX-style path resolved from the primary checkout and must point outside that checkout (normally `..` or a child of `..`). Its non-`..` segments must use portable filenames. Name templates must contain `{number}`, may contain `{repo}`, and must render one safe portable directory name rather than a nested path. The final rendered repository-specific name is validated again at creation time so unusual POSIX checkout names cannot silently create non-portable or ambiguous Windows paths.

Portable filename validation is intentionally strict in this pre-1.0 release. Concrete filesystem paths controlled by config must not contain Windows-invalid `<>:"|?*` characters, ASCII control characters, trailing spaces/dots, or reserved Windows device basenames such as `CON`, `NUL`, `COM1`, or `LPT1` (including extension forms such as `CON.txt`). This applies to project docs, copy paths, setup predicates, maintenance notes paths, worktree parents, and worktree names. It does not apply to `risk.paths`, which are advisory patterns rather than concrete filesystem destinations.

### `ports.primary`, `ports.issueBase`, `ports.prBase`, and `ports.modulo`

Defaults: `3100`, `3101`, `3201`, and `90`

Controls deterministic local port suggestions. Issue and PR ranges are `base + (number % modulo)` and must not overlap or exceed the TCP port range.

### `baseBranch`

Default: `main`

The protected integration branch. The guard blocks direct commits and pushes to this branch. Worktrees are created from `<provider.remote>/<baseBranch>` when available, falling back to the local branch with a visible warning when refresh or metadata lookup is unavailable.

Use GitHub branch protection too; the local guard is accident prevention, not a complete security control.

### `installMode`

Optional `"linked" | "vendored"`; omitting it means `vendored` for backward compatibility. `sfactory init` auto-selects `linked` for Node projects that already depend on sfactory (override with `--install-mode`).

- `vendored` copies the hook runtime (`.factory/runtime/`), schema, skill prompts, and a generated `.factory/context.md` into the repository. Multi-root installations store each skill prompt once in a canonical host root and install thin discovery-preserving references in the other host roots; Windsurf workflows and Gemini commands reference that same file instead of embedding another prompt copy. Hooks work before `npm install`, all authoritative prompt text remains local and visible in code review, and a single-root installation keeps the full prompt directly in that root. In factory worktrees, the vendored hook entrypoint delegates evaluation to the trusted primary checkout runtime when vendored runtime package versions differ or the local runtime cannot parse project configuration (including compatibility skew), preventing stale worktree copies from becoming the configuration parser of record; legacy copies may still require the documented managed-sync recovery. This is the right choice for non-Node projects, global/npx usage, and high-scrutiny environments.
- `linked` installs only thin static shims: `.factory/hook.mjs` delegates host hooks to the `sfactory/hook` export of the installed package; skill files are small stubs that load authoritative prompts through `sfactory skill <name>`; `$schema` and the operating contract (`sfactory context`, injected into SessionStart hook context) resolve live from the installed package. If hooks are disabled or any selected target lacks stable SessionStart support, linked sync also renders `.factory/context.md` as the on-disk fallback. Upgrades then ship through `npm install` with no `sfactory sync` unless a release adds new skills or changes host hook shapes — SessionStart surfaces a drift advisory in exactly that case.

  In hoisted monorepos the package may physically live in a parent `node_modules` rather than the project root's. Hook and skill resolution handle this automatically through Node resolution (plus a git-metadata fallback to the primary checkout for factory worktrees). The `$schema` editor reference is a static relative path, though: `sfactory init` computes the correct reference for the actual install location when the package is already installed, and `sfactory doctor` reports the corrected reference when a project-root-relative one does not resolve.

Switching modes is a config edit plus `sfactory sync`; sync removes the obsolete tree and rewrites unmodified factory hook entries without `--force`.

### `verifyCommand`

Default: empty

The canonical verification command agents must run before opening a factory PR, for example `npm run verify`, `make verify`, or `./scripts/verify`.

The command is executed by agents, by `worktree verify` for issue worktrees on the host, and by `pr verify`/`pr exec` through the configured isolation policy. When `pathScopes` is configured it remains the fallback verification command and is required so changes outside every scope still have a deterministic gate. `doctor` checks that it is configured and plausible, but does not run it.

### `verify.timeoutSeconds` and `verify.passEnv`

Defaults: `timeoutSeconds` inherits `isolation.timeoutSeconds` (1800 unless changed), `passEnv: []`

```json
{
  "verify": {
    "timeoutSeconds": 900,
    "passEnv": ["CI"]
  }
}
```

`verify.timeoutSeconds` bounds canonical verification independently from the general isolation timeout. It must be an integer from 1 to 7200. `verify.passEnv` is an explicit allowlist of environment variable names copied into host or isolated verification processes. Verification otherwise receives the same filtered environment treatment as setup commands. Do not pass token- or secret-like names unless the verification command truly requires them; `doctor` reports a `verify environment` warning for secret-like entries.

### `pathScopes`

Default: omitted (no path-scoped verification or setup)

Optional committed map from portable repository-relative path prefixes to a scoped verification command and optional additional setup commands:

```json
{
  "pathScopes": {
    "packages/app": {
      "verifyCommand": {
        "executable": "npm",
        "args": ["--prefix", "packages/app", "run", "verify"]
      },
      "setupCommands": [
        {
          "executable": "npm",
          "args": ["--prefix", "packages/app", "ci"],
          "ifMissing": "packages/app/node_modules"
        }
      ]
    },
    "packages/api": {
      "verifyCommand": { "shellCommand": "make -C packages/api verify" }
    }
  }
}
```

Rules:

- prefixes must be relative, remain inside the repository, and use portable path segments. Slash direction, `.` segments, duplicate separators, trailing separators, and Unicode NFC form are normalized before use; two prefixes that collide after that normalization or differ only by letter case are stable configuration errors. Nested overlapping prefixes such as `packages` and `packages/app` are intentionally allowed because the selection rule below is unambiguous;
- each scope requires exactly one `verifyCommand` object in the same structured `executable`/`args` form or explicit `shellCommand` form used by setup commands. A scoped command never has changed path text interpolated into it;
- the changed-file set for issue worktrees is the committed diff since the merge-base with the configured base branch plus non-ignored uncommitted and untracked working-tree changes. If the base ref or committed-diff evidence cannot be resolved, preparation or verification fails closed rather than guessing scope coverage. PR verification uses server changed-file metadata, including both endpoints of renames; if that metadata is incomplete, the root command is used because scope coverage cannot be proven;
- for each changed file, prefix comparison uses the same separator, Unicode NFC, and case-normalized form that collision validation uses; the longest prefix that either equals the file path or is a proper slash-delimited ancestor wins. Each file selects at most one scope. Distinct selected scopes run once each in lexicographically sorted prefix order. Files outside every scope do not trigger the root command when at least one scope matched; the root `verifyCommand` runs only when no scope matches any changed file;
- scoped verification uses the same filtered environment, `verify.timeoutSeconds`, and `verify.passEnv` as root verification. Every scoped command starts with the worktree root as its working directory; make package selection explicit with forms such as `npm --prefix packages/app ...`, `make -C packages/api ...`, or a repository script. `worktree verify` executes commands in the trusted issue worktree on the host. `pr verify` executes selected scopes through the configured `security.prExecutionMode` isolation policy exactly like root PR verification. `pr exec --command` remains an explicit operator command and does not perform scope selection;
- scoped `setupCommands` use the same conditional, timeout, filtered-environment, and structured/explicit-shell rules as `worktree.setupCommands`. Repository-global setup commands still run. Scoped setup commands are additional commands for the scopes selected during worktree preparation. A brand-new issue worktree normally has no changed paths yet, so issue scoped setup normally runs when an existing worktree is reused after implementation changes exist; PR worktree preparation can select scopes from the PR branch delta immediately;
- lifecycle labels, approvals, risk classification, ownership, issue numbers, and PR numbers remain repository-global. `pathScopes` does not create per-package lifecycle or config files;
- `.factory/config.local.json` cannot set or replace `pathScopes`; verification policy remains committed and reviewable. Older sfactory binaries reject the new key under the existing unknown-field policy, so use it only after upgrading every factory consumer.

When the map is omitted, verification and setup behavior is unchanged. `doctor` reports configured scopes and their longest-prefix selection rule without executing them.

### `verificationGuidance`

Default: `[]`

Project-specific instructions rendered into `.factory/context.md`, such as when broader end-to-end tests are required.

### `projectDocs`

Default: `["AGENTS.md"]`

Project documents exposed in the operating contract. Plain-string entries remain valid and mean required-upfront documents, preserving the original behavior:

```json
{
  "projectDocs": ["AGENTS.md"]
}
```

Entries may instead use an explicit object form. Required-upfront documents are read when a workflow requires project documentation:

```json
{
  "runtimeCompatibility": { "requiredFeatures": ["project-docs-object-form"] },
  "projectDocs": [{ "path": "AGENTS.md", "retrieval": "upfront" }]
}
```

Conditional documents use deterministic on-demand retrieval metadata:

```json
{
  "runtimeCompatibility": { "requiredFeatures": ["project-docs-object-form"] },
  "projectDocs": [
    "AGENTS.md",
    {
      "path": "docs/incident-response.md",
      "retrieval": "on-demand",
      "trigger": "an incident-response decision or report is required",
      "cue": "Incident reports include impact, timeline, mitigation, and follow-up sections."
    }
  ]
}
```

Rules:

- `path` must be relative and stay inside the project;
- object entries require `retrieval: "upfront"` or `retrieval: "on-demand"`;
- upfront entries do not carry `trigger` or `cue` metadata;
- on-demand entries require non-empty `trigger` and `cue` strings of at most 500 characters without control characters;
- `trigger` is the compact deterministic condition under which the agent reads the full authoritative document before acting or reporting;
- `cue` is the compact deterministic behavioral or reporting obligation retained in generated context while the full document is not loaded;
- cues are project-authored configuration, not AI-generated summaries, and they are never a substitute for reading the full document when the trigger occurs.

Generated context separates `Required upfront` documents from `On-demand retrieval cues`. Workflow skills instruct agents not to preload on-demand documents merely because they are configured. Do not use conditional retrieval to make required project standards optional; reserve it for policy that applies only when its stated trigger occurs.

Plain strings require no migration. Object entries are additive configuration input, but sfactory versions before conditional project-document support reject them under string-only validation. That is an explicit vendored hook-runtime compatibility boundary for already-created worktrees: use conditional entries only after upgrading every factory consumer, declare `project-docs-object-form` in `runtimeCompatibility.requiredFeatures` as shown above, and recover any legacy stale worktree through the managed-sync path in [upgrading.md](upgrading.md) rather than hand-editing `.factory/runtime/` or disabling hooks. The declaration is not required for plain-string input; object-form input written before the declaration existed is still classified structurally where the copied runtime supports that legacy boundary, but new object-form configuration should carry the machine-readable feature declaration. Normalized effective config output represents plain strings and object entries in the object form.

### `worktree.copyFiles`

Default: `[]`

Template files copied from the trusted primary checkout into new issue worktrees:

```json
{
  "copyFiles": [{ "from": ".env.example", "to": ".env.local", "ifMissing": true }]
}
```

Rules:

- paths must be relative, stay inside their respective checkout, use portable filenames, and must not use drive-prefixed or parent-traversal forms;
- destinations must be unique after normalizing slash direction, `.` path segments, Unicode NFC, and letter case; exact, case-only, separator-only, and normalization-only duplicates are validation errors because their behavior would depend on the host filesystem;
- symlinked destination path components are rejected; committed symlink or other non-regular-file sources are skipped with a warning;
- `ifMissing: true` preserves an existing destination;
- use only tracked, non-secret templates. The destination should be gitignored and must not be tracked;
- bytes are read from the committed `HEAD` version of the source, not from the mutable working-tree file. Dirty or untracked sources are skipped with a warning rather than propagated into a supposedly clean worktree;
- copied files and completion state are recorded in factory worktree preparation metadata;
- do not copy real `.env` files, credentials, or key material. Prefer non-secret local development values.

`doctor` warns when a source does not look like a reviewable template, appears to contain non-placeholder secret assignments, or when the destination is tracked/not ignored.

### `worktree.setupCommands`

Default: `[]`

Commands run inside newly created issue worktrees when their conditions match. They are repository-global; `pathScopes[*].setupCommands` may add scope-specific commands, but does not replace these global commands. Each command requires exactly one of two explicit forms.

Preferred structured form, launched without shell interpretation:

```json
{
  "setupCommands": [
    {
      "executable": "npm",
      "args": ["ci"],
      "ifFileExists": "package-lock.json",
      "ifMissing": "node_modules",
      "timeoutSeconds": 600,
      "passEnv": []
    }
  ]
}
```

Advanced explicit shell form:

```json
{
  "setupCommands": [
    {
      "shellCommand": "npm ci --ignore-scripts",
      "timeoutSeconds": 600
    }
  ]
}
```

Rules:

- `executable` may have an optional `args` string array;
- `shellCommand` is intentionally explicit and cannot be combined with `args`. It is interpreted by `/bin/sh` on macOS/Linux and by cmd.exe on Windows, so a single shell command is not portable unless written for both dialects. Prefer structured `executable`/`args` for cross-platform projects;
- `timeoutSeconds` is required to be an integer from 1 to 3600 and defaults to 600;
- `passEnv` contains exact environment variable names copied from the parent process. Matching is case-sensitive even on Windows because the filtered environment preserves both POSIX and Windows conventions; use canonical uppercase names such as `PATH`, `SYSTEMROOT`, or `NPM_CONFIG_CACHE` in shared cross-platform configs. Avoid token/secret-like names unless absolutely necessary;
- setup commands receive a filtered environment rather than the full parent environment. Token-like variables, proxy variables, cloud credentials, and SSH agent state are omitted unless explicitly named in `passEnv`;
- matching `ifFileExists`/`ifMissing` paths must be relative and stay inside the worktree;
- setup failure output is truncated and best-effort redacted, but redaction is not a substitute for environment filtering;
- timeouts terminate the spawned process tree where the platform supports process groups or task-tree termination. Setup completion is recorded in factory worktree metadata; `sfactory worktree repair` can explicitly resume interrupted preparation.

These commands are project-trusted configuration and may execute arbitrary code. On Windows, executable lookup follows effective `PATHEXT` ordering; `.cmd`/`.bat` shims are invoked through cmd.exe because Windows requires it, while `.ps1` and other interpreter scripts are not launched implicitly. Invoke an intended interpreter explicitly or use a deliberate `shellCommand` instead. Prefer direct executables where practical.

### `worktree.prCheckout`

Default: `trusted-authors`

Controls which PRs may be checked out into PR worktrees:

- `never` — disable PR worktree creation;
- `trusted-authors` — only complete GitHub author login forms in `trustedPrAuthors`, compared case-insensitively because GitHub account identity is case-insensitive;
- `any-author` — allow any PR author, while still applying control-plane protections.

A user explicitly approves an exception by reviewing `sfactory pr inspect <n>`, running `sfactory pr request-approval <n>` to write a digest-verified escalation record under `.factory/escalations/`, and then running interactive `sfactory pr approve <n>` — which refuses with `PR_APPROVAL_REQUIRED` without a matching fresh record covering every selected exception kind. The approval artifact binds the repository, PR number, exact head/base commits, and selected exception kinds. It is a local operator record, not portable cryptographic proof; agents must never create or modify files under `.factory/approvals/`. Approval cannot override `prCheckout: "never"`. In the especially risky combination `security.prExecutionMode: "host"` plus `prCheckout: "any-author"`, an untrusted author also requires the `untrusted` approval exception before host-side `pr verify` or `pr exec`; checkout policy alone is not sufficient evidence for executing PR-controlled code with host credentials.

PR checkout is also refused when the PR modifies control-plane files such as `.factory/**`, `.devin/**`, `.agents/**`, `.claude/**`, `.githooks/**`, nested `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`, agent rule/settings/MCP files, CI workflow files, dependency manifests/lockfiles, or build/container entrypoints. Dependency/build metadata is intentionally treated as control plane because it can redirect execution. After human review, an artifact-granted control-plane exception permits that exact head/base revision. If changed-file metadata is incomplete, checkout fails closed because control-plane changes cannot be ruled out.

Checkout-controlled git hooks are incompatible with safe PR worktree creation. If `core.hooksPath` is relative or inside repository-controlled content (including the optional tracked `.githooks` configuration), `worktree create --pr` refuses before checkout. Hook paths or individual hook symlinks resolving into repository-controlled content are also refused; every linked worktree belonging to the repository counts as repository-controlled content. The effective hook configuration is evaluated in the new linked-worktree context as well as the primary checkout so `includeIf` `gitdir`-conditional configuration cannot bypass validation. During the factory-controlled checkout operations themselves, git uses a temporary empty hooks directory so even trusted external hooks do not execute midway through creation. A genuine default `.git/hooks` location and absolute hook paths outside repository-controlled content are accepted, but external hooks may still run during later user or agent git operations after creation.

### `worktree.prSetup`

Default: `never`

Controls whether setup commands and configured copyFiles are applied in PR worktrees:

- `never` — safest default; always skip;
- `trusted-authors` — run only when the PR author login is listed in `trustedPrAuthors`;
- `always` — run for every PR; dangerous for public repositories.

Checkout trust and setup trust are deliberately separate. Even `trusted-authors` is not risk-free: a compromised dependency or account can still execute code through package lifecycle scripts. Approval artifacts do not enable setup when this value is `never`; `never` is an absolute no-execution policy. When setup is enabled and `security.prExecutionMode` is `isolated`, setup commands are converted to shell text and run through the configured isolation provider rather than directly on the host. Containerized or VM isolation without credentials is preferable for high-risk public repositories.

### `worktree.trustedPrAuthors`

Default: `[]`

Complete GitHub author login forms allowed by `trusted-authors` for checkout and, when configured, setup. Comparison is case-insensitive because GitHub account identity is case-insensitive, but distinct app/user login forms are not treated as equivalent. GitHub surfaces some app identities differently depending on API context; for Dependabot, include both forms if you intentionally trust it:

```json
{ "trustedPrAuthors": ["app/dependabot", "dependabot[bot]"] }
```

### `security.lifecycleMode` and `security.readyApprovers`

Defaults: `lifecycleMode: "strict"`, `readyApprovers: []`

Strict lifecycle mode mechanically validates issue state before implementation starts. Valid states are exactly one of `factory:draft`, `factory:ready`, `factory:in-progress`, `factory:in-review`, `factory:needs-human`, or `factory:failed`; implementation is allowed only for `factory:ready` or `factory:in-progress`, and there must be a recorded `factory:ready` labeling event plus a current server-visible title/body digest binding written by interactive `issue mark-ready`.

`readyApprovers` contains complete GitHub logins allowed to approve readiness and write its digest binding; comparison is case-insensitive because GitHub account identity is case-insensitive. Because interactive `mark-ready` uses the same actor for the initial label and binding, that actor must be allowlisted before any mutation. The default empty array deliberately means lifecycle state remains strict but actor allowlisting is optional: a well-formed binding from any visible author is accepted, although the visible author must match its payload. Configure exact human logins for stronger provenance and to prevent marked comments from other authors superseding an existing allowlisted binding. Introducing or changing the list does not rewrite historical ready events or bindings; operators must re-approve open ready or in-progress issues with `sfactory issue mark-ready <n>` when the binding author is absent or no longer listed. A legacy in-review issue uses the same renewal path but remains in review and implementation-ineligible. The historical ready-label actor remains diagnostic evidence rather than superseding a current matched binding. `doctor` reports an informational hardening note while the list is empty. GitHub events/comments are API evidence, not cryptographic proof, so external account and token controls still matter.

Human approval uses interactive `sfactory issue mark-ready <n>`, which records a SHA-256 digest over a length-prefixed UTF-8 title/body encoding in a marked GitHub issue comment. Title/body edits invalidate implementation until re-approval; ordinary comments do not. Issues approved before this mechanism existed fail closed until re-approved, including legacy issues already in `factory:in-review`; renewing such an issue does not change its lifecycle label or make implementation eligible again. Other deterministic transitions use `sfactory issue transition <n> --to ...`. Moving to `factory:in-progress` requires explicit `--claim fresh`, `--claim resume`, or `--claim takeover`; ownership metadata is cooperative coordination rather than approval or authorization. Agents must not mutate lifecycle labels or readiness bindings directly through `gh` or the GitHub API. `advisory` mode is a local convenience/escape setting and is reported by doctor rather than being a secure default.

### `security.prExecutionMode` and `security.strictCommandPolicy`

Defaults: `prExecutionMode: "isolated"`, `strictCommandPolicy: true`

Untrusted-author and control-plane PR checkout exceptions are authorized only through a local approval artifact created by interactive `sfactory pr approve <n>` after a `sfactory pr request-approval <n>` escalation record. The artifact binds the exact PR head/base commits and is invalidated when either changes. The artifact digest is integrity protection against accidental corruption/simple tampering, not a portable cryptographic signature or audit-grade proof of human approval; agents must never treat artifact files as authority they may create or modify.

`isolated` requires dependency installation, build, test, and verification commands in PR worktrees to run through the configured isolation provider. Use `sfactory pr verify` or `sfactory pr exec`; do not execute those commands directly inside a PR worktree. `host` is explicit unsafe compatibility mode: PR-controlled code receives host filesystem, network, credential, and account exposure according to the local environment. Doctor and generated context warn prominently.

`strictCommandPolicy` hardens the shell guard against common nested-shell payloads, dangerous GraphQL mutation names, GitHub API mutation endpoints, lifecycle-label mutation, catastrophic recursive removal shapes, conservative credential-file access shapes, and recognized dynamic execution inside factory PR worktrees. It remains accident prevention, not sandboxing. Disabling it is an explicit risk acceptance.

### `security.approvedModels`

Default: `[]`

Optional allowlist of compact model identifiers (1-128 characters of letters, digits, and `. _ : / @ + -`; unique). When non-empty, `sfactory audit record --step-type agent` requires `--model` and fails closed with `INVALID_INPUT` when the model is missing or not listed, before anything is appended. An empty list allows any valid model. This is recording-time policy, not a runtime model gate, and cannot be overridden in `.factory/config.local.json`. Declare `runtimeCompatibility.requiredFeatures: ["security-approved-models"]` when setting it.

### `security.extendedHooks`

Default: `false`

Opt in to generating `PostToolUse` and `SubagentStop` hooks (`node .factory/runtime/hooks/host-hook.js <host> post-tool|subagent-stop`) for hosts whose adapter declares `supportsExtendedHooks` (`devin` and `claude`). Other hosts are skipped without touching their files. Disabling the option strips only factory-owned entries and preserves user hooks. Hooks fail closed (exit 2 with a blocking JSON decision) on malformed input or an unresolvable primary checkout. `post-tool` blocks writes to protected `.factory/` stores and write tools while `SFACTORY_READ_ONLY=1`; `subagent-stop` blocks when the audit chain fails verification. Declare `runtimeCompatibility.requiredFeatures: ["security-extended-hooks"]` when enabling it; local overrides are rejected.

### `isolation.provider` and `isolation.image`

Defaults: `provider: "none"`, `image: ""`

Selects the dynamic PR execution provider:

- `none` — dynamic PR verification is intentionally unavailable; do not silently fall back to host execution;
- `docker` / `podman` — use the installed container runtime and explicit trusted `image`;
- `custom` — use `isolation.customRunner` for a company VM/remote sandbox or another operator-defined runner.

`none` is a fail-closed default, not a working verification configuration. Configure a trusted image intentionally, for example an internal dependency-verification image. Interactive init requires an explicit image answer rather than choosing a mutable tag for you; prefer digest-pinned or otherwise controlled image references.

### `isolation.network`, `isolation.pull`, `isolation.readOnlyRootfs`, `isolation.memory`, `isolation.tmpfsSize`, `isolation.pidsLimit`, and `isolation.timeoutSeconds`

Defaults: `network: "none"`, `pull: "missing"`, `readOnlyRootfs: true`, `memory: "2g"`, `tmpfsSize: "256m"`, `pidsLimit: 256`, `timeoutSeconds: 1800`

Docker/Podman invocations are constructed with no network by default, pull-if-missing behavior, a read-only root filesystem, all capabilities dropped, no-new-privileges, memory/PID limits with the swap limit pinned to the memory limit, a bind-mounted PR worktree at `/workspace` (with mount CSV escaping so commas or quotes in host paths remain one bind source), bounded noexec temporary `/tmp` and `/factory-tmp` filesystems sized by `isolation.tmpfsSize` with explicit world-writable sticky modes, and non-root POSIX host user/group mapping so bind-mounted worktree files stay host-owned. Where no unprivileged host identity exists (Windows hosts or POSIX root executions), the container user is forced to `65534:65534` (nobody) instead of defaulting to container root. The worktree `.git` metadata path is masked inside the container by a neutral placeholder file, and host-side worktree mutation is detected after execution by comparing `git status` snapshots: tracked-file modifications or new non-ignored files fail verification closed, and dirty PR worktrees are never reused. `network: "bridge"` exposes PR-controlled code to network access and may be necessary only for dependency downloads or integration behavior; treat it as explicit risk acceptance.

These limits reduce exposure but are not a perfect sandbox. Container escape, kernel/shared-host exposure, daemon permissions, image supply chain, bind-mount contents, and network policy remain relevant. High-risk execution belongs in a credentialless VM/remote sandbox where practical.

### `isolation.customRunner`

Default: empty executable and args

For `provider: "custom"`, configure explicit argv with `{worktree}` and `{command}` placeholders:

```json
{
  "isolation": {
    "provider": "custom",
    "customRunner": {
      "executable": "company-sandbox",
      "args": ["run", "--worktree", "{worktree}", "--", "{command}"]
    }
  }
}
```

The executable is launched without shell interpretation from a neutral filesystem-root working directory, not from the PR worktree. It must be an absolute executable path or a bare command name resolved through `PATH`; relative executable paths are rejected because their meaning is ambiguous and could depend on controlled directories. Each `{worktree}` and `{command}` placeholder must occur within a single configured argument string; the command remains one argv value rather than being split by a shell. Software Factory filters the process environment and doctor probes runner executable availability, but cannot prove that a custom runner actually isolates anything; the external system owns that security boundary.

### `risk.label` and `risk.paths`

Default label: `risk:high`; default paths: `[]`

High-risk paths are rendered into project context and templates so agents know when explicit human review is required. `risk.label` must not reuse any factory lifecycle label, because lifecycle mutation is a separate approval control. Examples might include authentication, authorization, payment, database migration, security header, deployment, or cryptographic code.

Pattern syntax is intentionally small and deterministic:

- `src/auth.ts` matches exactly that normalized path;
- `src/auth/` matches that directory prefix;
- `*` matches within one path segment, `**` matches across path separators, and `?` matches one non-separator character.

Matching uses normalized forward-slash paths and evaluates both current and rename-previous PR filenames. It is advisory classification input, not a complete proof that unclassified paths are safe. Independently of configured risk paths, `pr inspect` also reports deterministic execution-sensitive matches for dependency manifests/lockfiles, build/task entrypoints, CI, hooks, executable tool configuration, and similar paths. `pr apply-risk-label` applies the configured label when configured risk or execution-sensitive classification makes the PR high risk. Use that command as the canonical labeling path rather than hand-editing the risk label ad hoc; manual label edits are not classification evidence, and the command does not remove them.

### `maintenance.notesPath`

Default: unset

A project-owned markdown file containing dependency-specific or maintenance-specific gotchas for the factory-triage workflow.

### `review.required` and `review.skill`

Defaults: `required: true`, `skill: "factory-review"`

Controls whether generated context tells agents to run independent review before opening PRs. Keep this enabled unless you have a strong reason.

### `maxRepairCycles`

Default: `3`

Maximum verification/repair cycles before factory work escalates to `factory:failed` (workflow failures) or `factory:needs-human` (human decisions).

### `options.<name>` and `options.improvementProposals`

Defaults: every option disabled (`options.improvementProposals.enabled: false`, `maxCandidates: 3`, `workflows`: all six factory skills, `creationFlow: "draft"`, `dedupeOpenIssues: true`, `defaultLabels: []`, `policyPath` unset)

Top-level `options` is an extensible registry of opt-in workflow features. Each option uses an `{ enabled: boolean, ... }` shape and defaults to fully disabled, so omitting `options` changes nothing. Unknown option keys fail closed as configuration errors, and `.factory/config.local.json` cannot override `options`.

`options.improvementProposals` opts the listed factory workflows into non-blocking improvement capture: agents note evidence-backed improvement candidates during the run, report up to `maxCandidates` (1–10) under a `Factory improvement candidates` report section (or `None`), and ask the user which confirmed candidates to create. Validation restricts `workflows` to known factory skill names, `creationFlow` to `"draft"` or `"spec"`, and rejects any `factory:*` lifecycle label in `defaultLabels`. `policyPath` optionally points at a project-relative policy document; the packaged default is `.factory/policies/improvement-proposals.md`, which enforces draft-only creation and prohibits agents from marking issues ready. See `docs/factory.md` and the policy file for the capture and curation rules.

Because `options` is additive schema-version-1 input that older vendored hook runtimes reject, declare `runtimeCompatibility.requiredFeatures: ["workflow-options"]` when a project commits `options` and vendored worktree runtimes must classify the boundary.

## Local machine overrides

`.factory/config.local.json` is an optional **gitignored** overlay for preferences that legitimately differ by machine. It is never written by init, is ignored by committed-file synchronization, and is explicitly included in generated `.factory/.gitignore`. Use `sfactory config show` or `sfactory config show --json` to inspect the effective configuration and override provenance.

A vendored install syncs `.factory/config.local.schema.json`; in linked mode reference the packaged `assets/schema/factory-config.local.schema.json` inside `node_modules` instead. The file requires `"schemaVersion": 1` and rejects unknown keys. The factory refuses to read it through a symlinked `.factory` or `config.local.json` path so machine authority cannot be silently redirected outside the checkout.

Allowed keys:

| Key                                                                | Purpose                                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `layout.worktreeParent`, `layout.issueName`, `layout.prName`       | accommodate local disk layout or worktree naming preferences                                                       |
| `ports.primary`, `ports.issueBase`, `ports.prBase`, `ports.modulo` | avoid machine-local port collisions                                                                                |
| `provider.fetch`                                                   | disable network fetches on an offline or metered workstation                                                       |
| `isolation.provider`                                               | switch among `docker`, `podman`, and `custom` when the committed config already makes the selected provider viable |

Forbidden keys include `agents`, `verifyCommand`, `verify`, `pathScopes`, `worktree`, `security`, `risk`, `review`, `maintenance`, `options`, `baseBranch`, `installMode`, and all other workflow/security policy. Local config cannot set `isolation.provider` to `none`, cannot enable isolation when committed config uses `provider: "none"`, cannot invent a container image or custom runner, and cannot weaken trusted-author, approval, lifecycle, or execution policy. Combined committed and local values are revalidated as one configuration, so invalid port ranges or overlapping port allocations still fail closed.

Example:

```json
{
  "$schema": "./config.local.schema.json",
  "schemaVersion": 1,
  "ports": {
    "primary": 4100,
    "issueBase": 4101,
    "prBase": 4301,
    "modulo": 80
  },
  "provider": {
    "fetch": false
  }
}
```

Because the file is machine-local, every operator must create it intentionally; it is not copied into worktrees as authority and must never contain secrets. Doctor surfaces an informational `local config overlay` check when it is active. Invalid local config fails closed exactly like invalid committed config.

## Monorepos and nonstandard project layouts

The factory operates at the git repository root and keeps `.factory/config.json` singular. Optional `pathScopes` provide first-class path-scoped verification and setup selection for monorepos, but scoped commands still start at the worktree root. Make package selection explicit, for example `npm --prefix packages/app run verify` or `npm --prefix packages/app ci`, and arrange commands so they do not assume every workspace uses the same package manager or verification gate.

`layout` and `ports` can reduce path/port collisions between multiple factory-enabled repositories, but issue and PR numbers are still repository-global. `pathScopes` does not create package-local lifecycle, ownership, approval, risk, or factory configuration. Treat deeper package ownership or release-policy scoping as pre-1.0 residual scope rather than claiming full support.

## Init-time detection

Interactive `sfactory init` explains the selected `installMode`, prints verification suggestions, and shows a concise pre-write plan. High-confidence verification detection checks package scripts `verify`, `check`, then `ci` (using the detected package-manager runner); Makefile and Justfile `verify:`/`check:` targets; and `scripts/verify` or `scripts/verify.sh`. Interactive mode additionally displays lower-confidence candidates without treating them as a complete gate: package `test`/`lint`/`typecheck`/`build` scripts and common polyglot commands such as `pytest`, `cargo test`, `go test ./...`, `./gradlew check`, or `mvn test` when matching project files exist.

Interactive init offers detected copy/setup defaults with the default answer set to **no** and displays risk wording:

- `.env.example` can be copied to `.env.local` in new issue worktrees;
- npm, pnpm, yarn, or bun lockfiles can enable the matching dependency install setup command when `node_modules` is missing.

When GitHub access is available, interactive init also offers to run the equivalent of `sfactory labels create` after files are written. Failure of that optional handoff does not undo initialization; rerun `sfactory labels create` after correcting authentication or remote configuration.

`init --yes` does **not** silently enable either behavior. Use positive opt-ins when intentional:

```bash
sfactory init --yes --copy-config --setup-commands
```

The older negative flags `--no-copy-config` and `--no-setup-commands` remain explicit opt-outs and conflict with the positive forms.

## Generated context

In vendored mode `sfactory sync` renders `.factory/context.md`. In linked mode the same operating contract is rendered live by `sfactory context` and injected into SessionStart hooks; sync renders `.factory/context.md` when hooks are disabled or when a configured target lacks stable SessionStart support. SessionStart keeps the compact base safety rules inline and progressively references exact high-risk patterns by count, deterministic digest, and `sfactory context --section high-risk-paths --json` retrieval rather than inlining the full list. Agents read the trusted primary-checkout contract first. Do not edit generated context manually; edit config and sync again. Copies inside PR worktrees are evidence, not authority.

## Editor schema

The package ships `assets/schema/factory-config.schema.json` and `assets/schema/factory-config.local.schema.json`. In vendored mode `sync` copies them beside your config, and `.factory/config.json` references `"$schema": "./config.schema.json"` so compatible editors always validate against the schema of the installed package — offline, with no manual URL edits on upgrade. In linked mode the project config schema reference points into the installed package instead; run `sfactory sync --fix-schema` after switching modes to update the user-owned reference explicitly. A custom `$schema` pointing elsewhere is treated as an intentional editor choice. Doctor separately checks both whether a factory-owned reference resolves (`editor schema`) and whether that reference matches the current install mode (`config schema reference`).
