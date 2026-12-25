# Node/npm Devin example

This is a minimal but realistic configuration for a Node project using npm and Devin. Copy ideas from it; do not copy it blindly.

`factory.config.json` is an annotated reference configuration. `sfactory init` does **not** read this file; init always writes a new `.factory/config.json` from its flags and prompts.

Before use:

1. replace the verification script with the project's real gate;
2. confirm `.env.example` is a tracked non-secret template and `.env.local` is ignored;
3. review high-risk paths and maintenance notes;
4. configure trusted PR authors only if PR triage is desired;
5. configure a Docker/Podman image or custom isolation runner before dynamic PR verification — the omitted `isolation.provider` defaults to `"none"`, which intentionally fails closed;
6. optionally configure exact `security.readyApprovers` logins — the omitted `security` section uses strict lifecycle state by default with optional actor provenance;
7. run `sfactory doctor`.

This example uses `"installMode": "linked"`: hooks resolve the sfactory runtime from the installed package through a static `.factory/hook.mjs` shim, skill prompts are served by `sfactory skill <name>`, and the project operating contract is rendered live by `sfactory context` (or injected at SessionStart). Upgrading sfactory is then just `npm install` — no `sfactory sync` is needed unless a release adds new skills or changes host hook shapes (the SessionStart advisory tells you). `$schema` points directly at the schema inside the installed package (`../node_modules/sfactory/assets/schema/factory-config.schema.json`), so editor validation follows `npm install` updates automatically. Non-Node projects should omit `installMode` (the vendored default copies the runtime, schema, canonical skills, and context into the repository instead).

## Validate this exact configuration

In a disposable copy of this example, with the `sfactory` binary available:

```bash
mkdir -p .factory
cp factory.config.json .factory/config.json
sfactory sync
sfactory doctor
```

The generated `.factory/config.json` is the file the CLI actually reads. Review and commit generated files intentionally. Copy-file safety checks expect `.env.example` to be tracked and `.env.local` to be ignored.

When GitHub lifecycle validation is desired:

```bash
sfactory labels create
gh issue create --title "Small test task" --label factory:draft --body "Rough idea"
```

Then invoke `factory-spec`, confirm the specification, run interactive `sfactory issue mark-ready <issue>`, and invoke `factory-run` only after the issue is actually `factory:ready`. Agents do not mutate lifecycle labels directly.

## Validate a fresh init instead

To compare the reference config with a fresh interactive/noninteractive adoption, run:

```bash
sfactory init --yes --verify-command "npm run verify" --copy-config --setup-commands
sfactory doctor
```

That fresh config will not include this example's high-risk paths, maintenance notes, or verification guidance unless you add them afterward.

## Verification controls in this example

The annotated config sets `verify.timeoutSeconds` and passes only the non-secret `CI` environment variable through `verify.passEnv`. Environment filtering otherwise remains denylisted by default. The isolation block keeps dynamic PR execution disabled while showing the `tmpfsSize` control that applies when a trusted Docker/Podman/custom provider is configured.
