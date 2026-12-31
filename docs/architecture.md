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
{ "type": "module", "version": "0.3.0" }
```

The nested package boundary is essential because consumers may be CommonJS, ESM, or non-Node projects. The version lets copied hook runtimes render exact-version fallback commands without reading installation provenance back out of the mutable manifest.

Hook evaluation uses synchronous subprocess execution (`execFileSync`/`spawnSync`) throughout the core. That is a deliberate pre-1.0 simplification: the CLI is short-lived, and deterministic synchronous control flow keeps the failure model auditable. The cost is full process-spawn latency on every guarded shell command.

### Guard latency evidence

Measure the current cost offline after building the project:

```bash
npm run build && node scripts/measure-guard-latency.mjs --json
```

The harness creates a temporary primary checkout and linked worktree, measures representative allow and deny decisions (including nested-shell analysis at the current depth limit and one over-limit denial), checks that every fixture outcome still matches its expected allow/deny decision, and reports durations by command class. It does not print fixture command lines or command arguments, so measurement output cannot copy a secret embedded in a command. JSON output contains the complete duration samples; the default human output is an aggregate summary. The three measurement layers are:

- `static-evaluation` — parsing and policy decisions with injected branch/worktree resolvers;
- `in-process-hook` — the same primary-checkout resolution, config loading, real git probes, and evaluation performed by the host hook, without a fresh Node process;
- `end-to-end-hook` — the complete Devin guard hook child process, including Node startup, stdio payload handling, evaluation, and wire-format emission.

A 2026-12-23 measurement on macOS arm64 with Node v24.14.1 used 30 recorded iterations after 2 warmup iterations. Results are machine-dependent evidence, not a product metric or service-level objective:

| command class              | static median | in-process median | end-to-end median | end-to-end p95 |
| -------------------------- | ------------: | ----------------: | ----------------: | -------------: |
| `allow.read-only`          |       0.005ms |            40.9ms |            81.7ms |         88.3ms |
| `allow.branch-sensitive`   |       0.006ms |            48.4ms |            89.3ms |         93.6ms |
| `deny.merge`               |       0.006ms |            41.4ms |            82.5ms |         84.8ms |
| `deny.protected-push`      |       0.006ms |            42.2ms |            82.5ms |         86.3ms |
| `allow.nested-depth-limit` |       0.020ms |            42.2ms |            83.0ms |         88.6ms |
| `deny.nested-over-limit`   |       0.014ms |            41.4ms |            82.6ms |         89.3ms |

The Node child-process startup baseline had a 26.4ms median and 29.6ms p95. Guard parsing and policy evaluation are therefore effectively noise, including at the nested-shell depth limit; fixed process startup plus serial filesystem/git probes account for nearly all observed latency. Individual maxima reached 111.2ms, but p95 values stayed below 100ms in this run.

No numeric latency budget existed before this measurement. The pre-1.0 decision recorded here uses ordinary representative end-to-end median latency below about 100ms, no persistent p95 above 100ms, and no material cost in guard parsing itself. On this evidence the async refactor is closed as not needed: making `runCommand`/`runGit` asynchronous cannot remove Node startup or the need to spawn git probes, and much of the expensive probe sequence is data-dependent, so asynchronous execution would not remove the dominant serial spawn cost. Keep the synchronous model unless repeated current measurements exceed that budget or host evidence demonstrates an operational problem. Any future refactor must preserve the existing allow/deny outcomes, host wire formats, fail-closed malformed-input behavior, timeout behavior, and the invariant that the guard is accident prevention, not a sandbox.

## Adapter capabilities

Per-host behavior is consolidated in `src/agents/`: static adapter metadata in `adapters.ts` (hook paths, skill roots, invocation rendering) and wire-format codecs in `hook-codecs.ts` (payload extraction, environment variables, deny/session output encoding, doctor probe shapes). `src/hooks/host-hook.ts` is a codec-driven dispatcher with no per-host branches, and doctor probes consume codec probe shapes. Exhaustiveness is contract-tested: every hook-capable adapter must have a codec and vice versa.

Control-plane path protection in `src/core/control-plane.ts` deliberately remains host-agnostic security policy rather than being derived from configured adapters: PR-controlled content must never add automation for _any_ host, including hosts the project does not use. The contract test pins every adapter hook path inside control-plane coverage.

## Core module boundaries

The core is deliberately split into single-concern modules so each invariant has exactly one owner:

- **worktree engine** — `src/core/worktree.ts` is a thin re-export facade over `issue-worktree` and `pr-worktree` (creation flows) plus `worktree-clean`/`worktree-status`/`worktree-repair`/`worktree-prune` (maintenance flows). Shared implementation ownership is separate in `issue-ownership` (shared comment records, local continuity mirrors, claim validation) and is consumed by lifecycle transitions and strict issue-worktree creation rather than re-exported as a public worktree API. Importers depend on the facade; no cross-module function duplication exists.
- **audit log** — `src/core/audit.ts` owns the schema-versioned, SHA-256 hash-chained JSONL append path for `.factory/audit/audit.jsonl` (canonical-payload `entryHash`, monotonic `seq`, `prevHash` chaining, factory-lock serialization, symlink containment refusal, owner-only POSIX permissions) and `verifyAuditChain`, which fails closed with `AUDIT_CORRUPT` on any modified, deleted, inserted, reordered, or malformed line. Deterministic CLI gates record pass/failure outcomes with digest-only inputs, and `src/hooks/host-hook.ts` records denied commands only so allowed commands perform no audit I/O.
- **review evidence** — `src/core/pr-review-evidence.ts` owns the schema-v1/v2 compatibility rules, digest validation, atomic write path, feature/integration kind separation, integration commit-tuple and feature-chain freshness assessment for agent-written independent-review workflow records under `.factory/reviews/`; `pr-inspection` only consumes that assessment and supplies local commit-parent/ancestry evidence, while approval code remains separate under `pr-approvals`.
- **pure planning where practical** — decision logic that does not need the filesystem or git is extracted into pure functions (for example `issue-branch-plan.ts` decides branch resolution and reuse policy from plain inputs) so behavior is unit-testable without process or git fixtures.
- **external tool seams** — `src/core/github-cli.ts` is the only module that spawns `gh`; all GitHub API and CLI interaction flows through its narrow `gh`/`ghApiJson` helpers, and a contract test forbids direct `gh` invocation elsewhere. Git execution is likewise centralized in `src/core/git.ts`.
- **structured errors** — `src/core/errors.ts` declares the closed `FactoryError` code taxonomy; core/cli/sync throw `FactoryError` rather than plain `Error` so automation can branch on stable codes. The taxonomy is contract-tested.
- **test seams are explicit** — behavior needed only by integration tests (such as sync phase checkpoints used to simulate interruption) lives in `src/sync/test-hooks.ts` and is not part of the production runtime copy manifest; the runtime file list is explicit and contract-tested rather than prefix-derived.

## Managed-file ownership

For the operator-facing ownership matrix, see [ownership.md](ownership.md).

`sync` treats `.factory/runtime/` and each installed `factory-*` skill directory as exact managed directories. Depending on `agents.targets`, skill roots can include `.agents/skills`, `.claude/skills`, `.windsurf/skills`, and `.gemini/skills`. Multi-root vendored installations keep one canonical full copy of each skill and thin local references in non-canonical roots; generated Windsurf workflows and Gemini command wrappers are managed files and reference that canonical copy.

Hashes are recorded in `.factory/manifest.json`, alongside SHA-256 fingerprints of the generated hook entries written into each merged host hook file. Those fingerprints let later sfactory versions recognize unmodified factory hook output after the generated shape changes — upgrades replace them without `--force`, while entries matching neither the current shape nor a recorded fingerprint still fail closed as possible user customizations. For files that remain desired, validation compares recorded content hashes with freshly computed desired hashes: if a hash is stale while the corresponding generated file is unchanged and already correct, check mode reports `.factory/manifest.json` as drift and a mutating sync refreshes only that metadata. `.factory/.gitignore` is managed so local locks, operation journals, backups, and worktree preparation state, issue-ownership mirrors, approval artifacts, review evidence, and the audit log do not become accidental project content. A file modified after installation conflicts rather than being silently overwritten. `--force` is an explicit override. When a target is removed from `agents.targets`, previously managed files for that target are removed when their hashes still match; user-modified or unrecognized content conflicts rather than being silently deleted.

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
- strict lifecycle mode validates exactly-one lifecycle state, implementation eligibility, recorded readiness, current specification digest bindings, and optional approval authors matched as complete case-insensitive GitHub login identities; lifecycle transitions go through factory commands rather than direct agent label mutation;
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

## Machine-output contract boundary

`src/core/pr-merge-readiness-contract.ts` is the source of truth for merge-readiness reason codes and their stable impact/category metadata; the serialized impact is derived from that metadata rather than repeated at each assessment call site. `assets/schema/pr-merge-readiness.schema.json` is the packaged consumer-facing envelope schema, while `test/fixtures/pr-merge-readiness/` contains synthetic offline golden examples. Contract tests compare implementation serialization, schema enums, canonical CLI documentation, and fixtures; they validate drift rather than introducing a general documentation-generation framework. The implementation remains authoritative for behavior, and the schema intentionally distinguishes required machine-contract fields from additive optional evidence/extension fields.

## Programmatic API

The root export exposes a deliberately small integration surface: config validation/loading, guard evaluation, structured factory errors, worktree create/cleanup/status/repair/prune, PR inspection, verification execution primitives, sync/uninstall/recovery operations, and port calculation. It is useful for adapter authors, but remains unstable while the package is pre-1.0. Adapter-specific wire formats are covered by fixture tests and remain beta until validated against live host versions.
