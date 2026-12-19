# Node/npm Devin example

This is a minimal but realistic configuration for a Node project using npm and Devin. Copy ideas from it; do not copy it blindly.

`factory.config.json` is an annotated reference configuration. `software-factory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

Before use:

1. replace the verification script with the project's real gate;
2. confirm `.env.example` is a tracked non-secret template and `.env.local` is ignored;
3. review high-risk paths and maintenance notes;
4. configure trusted PR authors only if PR triage is desired;
5. configure a Docker/Podman image or custom isolation runner before dynamic PR verification — the explicit `provider: "none"` example intentionally fails closed;
6. optionally configure exact `security.readyApprovers` logins; the empty example keeps strict lifecycle state but makes actor provenance optional;
7. run `software-factory doctor`.

`$schema` points at the sibling `./config.schema.json` copy that `software-factory sync` keeps aligned with the installed package version; no manual edits are needed on upgrade.

## Validate this exact configuration

In a disposable copy of this example, with the `software-factory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
software-factory sync
software-factory doctor
```

The generated `.factory/config.json` is the file the CLI actually reads. Review and commit generated files intentionally. Copy-file safety checks expect `.env.example` to be tracked and `.env.local` to be ignored.

When GitHub lifecycle validation is desired:

```bash
software-factory labels create
gh issue create --title "Small test task" --label factory:draft --body "Rough idea"
```

Then invoke `factory-spec`, confirm the specification, run interactive `software-factory issue mark-ready <issue>`, and invoke `factory-run` only after the issue is actually `factory:ready`. Agents do not mutate lifecycle labels directly.

## Validate a fresh init instead

To compare the reference config with a fresh interactive/noninteractive adoption, run:

```bash
software-factory init --yes --verify-command "npm run verify" --copy-config --setup-commands
software-factory doctor
```

That fresh config will not include this example's high-risk paths, maintenance notes, or verification guidance unless you add them afterward.
