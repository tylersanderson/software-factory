# Polyglot and non-Node adoption

Software Factory does not require the managed project itself to be a Node project. The CLI requires Node.js 22.14 or newer on the operator machine, but the verified project can use Make, Just, shell scripts, Python, Rust, Go, Java, or any other toolchain.

The examples in [examples/non-node-project](../examples/non-node-project/) and [examples/non-devin-agent-project](../examples/non-devin-agent-project/) are annotated references. This guide explains the adoption decisions behind them.

## 1. Choose the installation shape

For a non-Node project, use the packaged global binary or an exact pinned npm invocation to initialize the project. Vendored mode is the normal fit because there is no project `node_modules` tree from which hooks and prompts can be resolved.

```bash
npm exec --yes -- sfactory@<exact-version> init
```

Interactive init detects common verification entrypoints:

- `package.json` scripts named `verify`, `check`, or `ci` when a Node-adjacent project is present;
- Makefile or Justfile targets named `verify` or `check`;
- `scripts/verify` or `scripts/verify.sh` when executable;
- broader candidate tools such as pytest, Cargo, Go, Gradle, or Maven as suggestions, not automatic policy.

Detection is a starting point. Review the generated `.factory/config.json`; the verification command is repository policy and should be explicit.

## 2. Make verification canonical and hermetic

Set `verifyCommand` to the real project gate, for example:

```json
{
  "schemaVersion": 1,
  "verifyCommand": "make verify",
  "verify": {
    "timeoutSeconds": 1800,
    "passEnv": []
  }
}
```

Prefer a stable target such as `make verify`, `just verify`, or `./scripts/verify` over embedding a long shell pipeline in configuration. The target can then orchestrate formatting, linting, type checking, unit tests, and integration tests consistently for humans and agents.

`verify.timeoutSeconds` applies to canonical verification in both host and isolated execution. It defaults to `isolation.timeoutSeconds` when omitted. Keep `verify.passEnv` empty unless a non-secret variable is strictly required. If tests need credentials, redesign the test boundary or use a reviewed local secret mechanism outside the committed config; do not weaken the default environment filtering.

## 3. Decide how agents receive instructions

`agents.targets` is independent of language. A Python repository can use Devin, Claude, Codex, Cursor, Windsurf, Gemini, manual operation, or a combination. Use an empty target list for core CLI-only adoption:

```json
{
  "schemaVersion": 1,
  "agents": {
    "targets": [],
    "hooks": false,
    "skills": false,
    "instructions": false
  },
  "verifyCommand": "make verify"
}
```

In linked mode, hosts with native SessionStart support receive dynamic operating-contract context. Cursor, Windsurf, and manual workflows do not provide that injection point, so linked sync manages `.factory/context.md` when hooks are disabled or any selected target lacks SessionStart support. In vendored mode the context file is always part of the generated project surface.

## 4. Model project-specific risk

Use committed configuration to teach agents which files require care:

- `risk.paths` for migration, deployment, data-access, security, or release-sensitive paths;
- `verificationGuidance` for focused tests humans expect before the full gate;
- `projectDocs` for stable architecture or operational references, using on-demand trigger/cue entries for conditional operating policy;
- `maintenance.notesPath` for repository-specific recurring maintenance knowledge.

Do not encode secrets, host-specific absolute paths, or one person's machine layout into committed config. Use documentation links and relative project paths instead.

## 5. Isolate dynamic PR execution

The default `isolation.provider` is `none`, so dynamic dependency/build/test execution in PR worktrees fails closed. That is correct for initial adoption. Enable it only when the project has a trusted execution image or runner.

For Docker or Podman, pin a trusted image that already contains the project toolchain, for example an internally reviewed image with Python, Rust, Go, Java, or system dependencies preinstalled. Network default is `none`; enable network only after considering dependency resolution and supply-chain exposure.

Container temporary filesystems are bounded by `isolation.tmpfsSize` (default `256m`). Increase it only when legitimate toolchains need more temporary space:

```json
{
  "schemaVersion": 1,
  "isolation": {
    "provider": "docker",
    "image": "registry.example.com/polyglot-verifier:2026-01",
    "network": "none",
    "tmpfsSize": "512m"
  }
}
```

A custom runner can be appropriate for existing hardened CI infrastructure, but its command template must preserve the worktree/command separation contract documented in [configuration.md](configuration.md).

## 6. Use local machine overrides only for machine preferences

Different operators may use Docker on one machine and Podman on another. If committed config already contains viable settings for both providers, `.factory/config.local.json` can select between them locally. It can also adjust worktree layout, deterministic ports, or fetch behavior.

The overlay cannot change verification commands, trusted authors, lifecycle policy, risk policy, agent targets, setup commands, or host execution mode, and it cannot select `isolation.provider: "none"`. Those are repository trust decisions and belong in reviewed commits.

Inspect effective provenance with:

```bash
sfactory config show
sfactory config show --json
```

## 7. Roll out incrementally

A low-risk adoption sequence is:

1. initialize with core CLI or one agent host;
2. verify `make verify`/`just verify`/script behavior manually;
3. run `sfactory sync` and inspect generated ownership;
4. run `sfactory doctor` and resolve warnings rather than treating nonzero-only failures as the whole signal;
5. exercise one `factory:draft` documentation or test change end to end;
6. only then configure trusted authors and isolated PR verification;
7. expand labels, branch protection, and external CI as described in [team-rollout.md](team-rollout.md).

Do not begin with `worktree.prSetup` enabled for PRs or `security.prExecutionMode: "host"`. Those are explicit risk acceptance settings, not convenience features.

## 8. Keep upgrades predictable

Vendored projects refresh their copied runtime, schemas, context, skills, and hooks with:

```bash
sfactory sync
```

After upgrading the CLI package, rerun sync and doctor. If `installMode` was changed and the project-owned `$schema` reference no longer matches, doctor reports the mismatch; use `sfactory sync --fix-schema` to update it deliberately.

Before upgrading, review [CHANGELOG.md](../CHANGELOG.md), [compatibility.md](compatibility.md), and [upgrading.md](upgrading.md). Pre-1.0 minor releases may intentionally change CLI, generated files, schemas, hooks, and machine JSON.
