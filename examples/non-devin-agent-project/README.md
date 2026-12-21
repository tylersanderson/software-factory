# Non-Devin agent example

This example targets Claude Code. The same pattern can be adapted for Codex, Cursor, Windsurf, or Gemini by changing `agents.targets`.

`factory.config.json` is an annotated reference configuration. `sfactory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

The example keeps `factory.config.json` minimal and relies on safe defaults: lifecycle enforcement is strict (with `security.readyApprovers` empty, so actor provenance is optional), PR exceptions require local interactive approval artifacts, dynamic PR execution requires isolation, and `isolation.provider` defaults to `"none"` so dynamic PR verification fails closed until a trusted Docker/Podman image or custom runner is configured.

Non-Devin adapters are beta. Generated files and `sfactory doctor` prove that configuration and the hook runtime are present, not that the host application loaded them. Validate one live host installation before relying on mechanical guardrails.

## Validate this exact configuration

In a disposable copy of this example, with the `sfactory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
sfactory sync
sfactory doctor
```

Then open the primary checkout in Claude Code, confirm skill discovery, and validate hook enforcement using the safe protocol in [docs/host-setup.md](../../docs/host-setup.md) before using the workflow on real issues.

## Validate a fresh init instead

```bash
sfactory init --yes --agents claude --verify-command "make verify"
sfactory doctor
```

That validates equivalent Claude adoption flags, not every annotated field in `factory.config.json`.

## Verification controls in this example

The annotated config demonstrates an explicit `verify.timeoutSeconds` with an empty `verify.passEnv` allowlist, plus the default-safe disabled isolation provider with a bounded `tmpfsSize` value ready for a later trusted provider decision.
