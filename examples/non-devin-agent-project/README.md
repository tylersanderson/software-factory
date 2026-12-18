# Non-Devin agent example

This example targets Claude Code. The same pattern can be adapted for Codex, Cursor, Windsurf, or Gemini by changing `agents.targets`.

`factory.config.json` is an annotated reference configuration. `software-factory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

The security sections are explicit for reviewability: lifecycle enforcement is strict, PR exceptions use local interactive approval artifacts, dynamic PR execution requires isolation, and the example `isolation.provider` remains `none` so dynamic PR verification fails closed until a trusted Docker/Podman image or custom runner is configured. `security.readyApprovers` is empty, meaning actor provenance is optional even though lifecycle state remains strict.

Non-Devin adapters are beta. Generated files and `software-factory doctor` prove that configuration and the hook runtime are present, not that the host application loaded them. Validate one live host installation before relying on mechanical guardrails.

## Validate this exact configuration

In a disposable copy of this example, with the `software-factory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
software-factory sync
software-factory doctor
```

Then open the primary checkout in Claude Code, confirm skill discovery, and validate hook enforcement using the safe protocol in `docs/host-setup.md` before using the workflow on real issues.

## Validate a fresh init instead

```bash
software-factory init --yes --agents claude --verify-command "make verify"
software-factory doctor
```

That validates equivalent Claude adoption flags, not every annotated field in `factory.config.json`.
