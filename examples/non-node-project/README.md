# Non-Node/core CLI example

This example demonstrates a non-Node project using only the core CLI. `agents.targets` is empty, so no hooks, skills, or `AGENTS.md` integration are generated.

`factory.config.json` is an annotated reference configuration. `sfactory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

The example keeps `factory.config.json` minimal and relies on safe defaults: lifecycle enforcement is strict (with `security.readyApprovers` empty, so actor provenance is optional), PR exceptions require local interactive approval artifacts, dynamic PR execution requires isolation, and `isolation.provider` defaults to `"none"` so dynamic PR verification fails closed until a trusted Docker/Podman image or custom runner is configured.

`verifyCommand` intentionally points at `make verify`; replace the Makefile target with the real project gate. The annotated `verify` block shows an explicit timeout with an empty environment allowlist, and the `isolation` block keeps dynamic PR execution disabled while demonstrating the bounded `tmpfsSize` control used if a trusted provider is configured later. A human can still create issue and PR worktrees, inspect status, and clean them using the CLI. See [docs/manual-operator.md](../../docs/manual-operator.md) and [docs/polyglot-adoption.md](../../docs/polyglot-adoption.md).

## Validate this exact configuration

In a disposable copy of this example, with the `sfactory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
sfactory sync
sfactory doctor
```

Every command above is valid under this example's strict lifecycle configuration. To exercise the strict GitHub-backed issue and worktree path (requires `gh` and a real eligible issue), follow [GitHub-backed strict lifecycle mode](../../docs/manual-operator.md#github-backed-strict-lifecycle-mode-default).

## Optional: advisory-mode-only local layout exercise

This is **not** validation of the strict reference configuration. Explicit slug/prefix worktree creation without GitHub metadata requires a repository deliberately configured with advisory lifecycle mode; `--no-fetch` alone does not skip strict lifecycle or ownership validation. Advisory mode is a deliberate trust decision and is not the default. In a separate disposable copy, set the following in `.factory/config.json` (do not change `factory.config.json` in this example):

```json
"security": { "lifecycleMode": "advisory" }
```

Then:

```bash
sfactory worktree create 123 example-task chore --no-fetch
sfactory worktree status 123
sfactory worktree clean 123 --if-exists
```

See [Advisory lifecycle mode offline use](../../docs/manual-operator.md#advisory-lifecycle-mode-offline-use).

## Validate a fresh init instead

```bash
sfactory init --yes --agents none --verify-command "make verify"
sfactory doctor
```

That validates equivalent core-only adoption flags, not every annotated field in `factory.config.json`.
