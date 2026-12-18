# Non-Node/core CLI example

This example demonstrates a non-Node project using only the core CLI. `agents.targets` is empty, so no hooks, skills, or `AGENTS.md` integration are generated.

`factory.config.json` is an annotated reference configuration. `software-factory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

The security sections are explicit for reviewability: lifecycle enforcement is strict, PR exceptions use local interactive approval artifacts, dynamic PR execution requires isolation, and the example `isolation.provider` remains `none` so dynamic PR verification fails closed until a trusted Docker/Podman image or custom runner is configured. `security.readyApprovers` is empty, meaning actor provenance is optional even though lifecycle state remains strict.

`verifyCommand` intentionally points at `make verify`; replace the Makefile target with the real project gate. A human can still create issue and PR worktrees, inspect status, and clean them using the CLI. See `docs/manual-operator.md` in the package repository.

## Validate this exact configuration

In a disposable copy of this example, with the `software-factory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
software-factory sync
software-factory doctor
software-factory worktree create 123 example-task chore --no-fetch
software-factory worktree status 123
software-factory worktree clean 123 --if-exists
```

The explicit slug/prefix form demonstrates local operation when GitHub issue metadata is unavailable.

## Validate a fresh init instead

```bash
software-factory init --yes --agents none --verify-command "make verify"
software-factory doctor
```

That validates equivalent core-only adoption flags, not every annotated field in `factory.config.json`.
