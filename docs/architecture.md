# Architecture

## Design goal

The package separates deterministic machinery from prompt workflow:

- **core** — git/worktree/config/guard behavior that can be tested;
- **CLI** — command orchestration and output;
- **agent adapters** — host-specific generated files, workflow invocation rendering, and hook payload normalization;
- **hook entrypoints** — thin host hook runtimes over deterministic core guard/session logic;
- **sync** — installation, ownership, drift detection, upgrades, disabling, and uninstall support;
- **assets** — skills, templates, and schema distributed with the package.

This separation prevents prompt files from being the only enforcement mechanism.

## Runtime dependency policy

The package intentionally has zero runtime dependencies. Benefits:

- smaller supply-chain surface;
- easier installation in non-Node projects;
- hook runtime can be committed into consumers without bundling dependencies;
- fewer upgrade conflicts.

Use Node built-ins where practical. Development-only tooling may use dependencies.

## Hook runtime delivery: vendored copying and linked shims

`installMode` selects how the hook runtime reaches consumers. In the vendored default, consumers commit `.factory/runtime/`, containing only the compiled core/hook JavaScript needed at runtime. This means hooks work even before `npm install` in the consuming repository and behavior is visible in code review — the right trade-off for non-Node projects and self-contained installs.

In `linked` mode, consumers instead commit a single static `.factory/hook.mjs` shim. The shim never changes across sfactory versions: host hook entries invoke `node .factory/hook.mjs <host> <kind>`, and the shim dynamically imports the `sfactory/hook` package export. Node module resolution walks up from the shim, so hoisted monorepo `node_modules` layouts resolve correctly. Because the implementation lives in the installed package, guard and session-hook updates ship with `npm install` and never require a resync. The shim fails closed when the package cannot be loaded: guard invocations emit the host's deny wire encoding with a `run npm install` operator message, and session-start emits a warning context instead of crashing. The vendored tree (`.factory/runtime/`) is removed when switching to linked mode and vice versa.

`.factory/runtime/package.json` contains `"type": "module"` and the generating package version, for example:

```json
{ "type": "module", "version": "0.2.0" }
```

The nested package boundary is essential because consumers may be CommonJS, ESM, or non-Node projects. The version lets copied hook runtimes render exact-version fallback commands without reading installation provenance back out of the mutable manifest.

Hook evaluation uses synchronous subprocess execution (`execFileSync`/`spawnSync`) throughout the core. That is a deliberate pre-1.0 simplification: the CLI is short-lived, and deterministic synchronous control flow keeps the failure model auditable. The cost is full process-spawn latency on every guarded shell command. If hook latency becomes an operational complaint, the leverage point is an async refactor of `runCommand`/`runGit` behind the same call signatures; it is recorded here as known deferred work rather than an oversight.

## Adapter capabilities

Per-host behavior is consolidated in `src/agents/`: static adapter metadata in `adapters.ts` (hook paths, skill roots, invocation rendering) and wire-format codecs in `hook-codecs.ts` (payload extraction, environment variables, deny/session output encoding, doctor probe shapes). `src/hooks/host-hook.ts` is a codec-driven dispatcher with no per-host branches, and doctor probes consume codec probe shapes. Exhaustiveness is contract-tested: every hook-capable adapter must have a codec and vice versa.

Control-plane path protection in `src/core/control-plane.ts` deliberately remains host-agnostic security policy rather than being derived from configured adapters: PR-controlled content must never add automation for _any_ host, including hosts the project does not use. The contract test pins every adapter hook path inside control-plane coverage.

## Core module boundaries

The core is deliberately split into single-concern modules so each invariant has exactly one owner:

- **worktree engine** — `src/core/worktree.ts` is a thin re-export facade over `issue-worktree` and `pr-worktree` (creation flows) plus `worktree-clean`/`worktree-status`/`worktree-repair`/`worktree-prune` (maintenance flows). Shared implementation ownership is separate in `issue-ownership` (shared comment records, local continuity mirrors, claim validation) and is consumed by lifecycle transitions and strict issue-worktree creation rather than re-exported as a public worktree API. Importers depend on the facade; no cross-module function duplication exists.
- **review evidence** — `src/core/pr-review-evidence.ts` owns the schema, digest validation, atomic write path, and freshness assessment for agent-written independent-review workflow records under `.factory/reviews/`; `pr-inspection` only consumes that assessment and approval code remains separate under `pr-approvals`.
- **pure planning where practical** — decision logic that does not need the filesystem or git is extracted into pure functions (for example `issue-branch-plan.ts` decides branch resolution and reuse policy from plain inputs) so behavior is unit-testable without process or git fixtures.
- **external tool seams** — `src/core/github-cli.ts` is the only module that spawns `gh`; all GitHub API and CLI interaction flows through its narrow `gh`/`ghApiJson` helpers, and a contract test forbids direct `gh` invocation elsewhere. Git execution is likewise centralized in `src/core/git.ts`.
- **structured errors** — `src/core/errors.ts` declares the closed `FactoryError` code taxonomy; core/cli/sync throw `FactoryError` rather than plain `Error` so automation can branch on stable codes. The taxonomy is contract-tested.
- **test seams are explicit** — behavior needed only by integration tests (such as sync phase checkpoints used to simulate interruption) lives in `src/sync/test-hooks.ts` and is not part of the production runtime copy manifest; the runtime file list is explicit and contract-tested rather than prefix-derived.

## Managed-file ownership

For the operator-facing ownership matrix, see [ownership.md](ownership.md).

`sync` treats `.factory/runtime/` and each installed `factory-*` skill directory as exact managed directories. Depending on `agents.targets`, skill roots can include `.agents/skills`, `.claude/skills`, `.windsurf/skills`, and `.gemini/skills`. Generated Windsurf workflows and Gemini command wrappers are managed files.

Hashes are recorded in `.factory/manifest.json`, alongside SHA-256 fingerprints of the generated hook entries written into each merged host hook file. Those fingerprints let later sfactory versions recognize unmodified factory hook output after the generated shape changes — upgrades replace them without `--force`, while entries matching neither the current shape nor a recorded fingerprint still fail closed as possible user customizations. `.factory/.gitignore` is managed so local locks, operation journals, backups, and worktree preparation state, issue-ownership mirrors, approval artifacts, and review evidence do not become accidental project content. A file modified after installation conflicts rather than being silently overwritten. `--force` is an explicit override. When a target is removed from `agents.targets`, previously managed files for that target are removed when their hashes still match; user-modified or unrecognized content conflicts rather than being silently deleted.

Merged files are different:

- host hook files preserve unrelated settings/hooks where the host format permits it: `.devin/hooks.v1.json`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.windsurf/hooks.json`, and `.gemini/settings.json`;
- `AGENTS.md` updates only a marked factory block;
- `.prettierignore` updates only a marked factory block that excludes the vendored runtime from whole-repository Prettier gates, while preserving project-owned entries;
- `package.json` scripts are optional aliases. Because the file is user-owned, conflicting custom or legacy alias values are reported rather than overwritten.

The core worktree engine returns structured next actions rather than host-specific slash commands. `src/agents/` decides how a selected host invokes the corresponding skill.

## Enforcement and prompt boundaries

```text
trusted primary checkout
  ├─ .factory/config.json          project-owned policy
  ├─ .factory/context.md           generated operating contract
  ├─ host hook file ──► guard runtime ──► deterministic accident prevention
  └─ agent skill prompt ──► agent behavior guidance (not enforcement)

issue worktree                     PR worktree
trusted source state               untrusted PR-controlled content
host-side canonical verification   evidence only; never a new agent root
                                   dynamic execution through isolation

human operator
  ├─ interactive issue mark-ready ──► lifecycle API transition
  └─ interactive pr approve ────────► local exact-head/base approval artifact
```

The CLI and guard enforce a small set of deterministic invariants: worktree ownership, branch collisions, issue lifecycle metadata, PR author/control-plane/approval policy, isolated PR execution selection, recognized merge/base-branch/command-mutation forms, locking, and recovery. The skills specify the broader development process, but prompts cannot enforce it. Human review, branch protection, required checks, separate identities, network policy, and credential scope remain authoritative.

## Trust boundaries

- git/GitHub identifiers and branch names are passed using argument arrays, not shell interpolation;
- configured setup commands are trusted project configuration and may execute arbitrary code;
- setup commands use explicit executable/argv or explicit shell forms, filtered environments, timeouts, and sanitized bounded error output;
- strict lifecycle mode validates exactly-one lifecycle state, implementation eligibility, recorded readiness, and optional ready actors matched as complete case-insensitive GitHub login identities; lifecycle transitions go through factory commands rather than direct agent label mutation;
- PR metadata uses paginated REST changed-file data and rename-aware control-plane detection; incomplete metadata fails closed;
- PR checkout is restricted by author trust policy and fails closed for control-plane modifications or checkout-controlled hooks;
- PR exceptions require local interactive approval artifacts bound to exact head/base commits. Artifact digests are integrity checks, not portable cryptographic proof;
- dynamic dependency/build/test/verification execution in PR worktrees defaults to configured Docker/Podman/custom isolation; `provider: "none"` fails closed and host execution is explicit unsafe compatibility posture;
- PR setup defaults to `never` because PR-controlled dependency code is untrusted, and approval never overrides that absolute no-setup policy;
- files inside PR worktrees are evidence, not authority, and must not become a new agent project root;
- issue/PR text is prompt input, not authority;
- atomic managed-file writes use unpredictable exclusive temporary files and reject symlinked managed trees;
- mutating install/uninstall operations are serialized with a lock and journaled for recovery, interrupted journals block later mutations until explicit recovery, and forced replacement of user-modified content creates backups first; lock and journal liveness use process-start tokens where the platform exposes them so a reused PID is not mistaken for the original holder (falling back to PID-only liveness with explicit operator recovery where tokens are unavailable);
- worktree mutations use the same mutation lock, while copy/setup completion and provenance are recorded for worktree status and explicit repair;
- the guard is accident prevention, not sandboxing.

## Configuration schema boundary

`assets/schema/factory-config.schema.json` is an editor-time approximation of the runtime validator in `src/core/config.ts`; the runtime validator is authoritative and fails closed. The schema encodes every per-field constraint representable in draft 2020-12 (types, enums, numeric bounds, string patterns, and expressible cross-field coupling such as isolation provider/image/runner requirements). Cross-field arithmetic (port-range overlap), rendered-output rules (token-substituted directory names), and substring/semantic checks cannot be represented in JSON Schema and remain runtime-only. The exact divergence set is enumerated and contract-tested in `test/unit/schema-contract.test.ts`: schema acceptance with runtime rejection outside that documented set, or any schema rejection of runtime-valid input, fails the test suite.

## Programmatic API

The root export exposes a deliberately small integration surface: config validation/loading, guard evaluation, structured factory errors, worktree create/cleanup/status/repair/prune, PR inspection, verification execution primitives, sync/uninstall/recovery operations, and port calculation. It is useful for adapter authors, but remains unstable while the package is pre-1.0. Adapter-specific wire formats are covered by fixture tests and remain beta until validated against live host versions.
