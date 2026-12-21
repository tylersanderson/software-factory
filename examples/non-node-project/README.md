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
sfactory worktree create 123 example-task chore --no-fetch
sfactory worktree status 123
sfactory worktree clean 123 --if-exists
```

The explicit slug/prefix form demonstrates local operation when GitHub issue metadata is unavailable.

## Validate a fresh init instead

```bash
sfactory init --yes --agents none --verify-command "make verify"
sfactory doctor
```

That validates equivalent core-only adoption flags, not every annotated field in `factory.config.json`.
