# Stage 3 evals

Self-contained evaluation workspace for the judged skills (`factory-spec`, `factory-run`, `factory-review`) and the end-to-end chain in `.factory/workflow.json` (`workflow`). It has no dependencies and is excluded from the root `package.json` dependencies and `files`.

## Layout

- `lib/runner.mjs` — pure Node ESM runner.
- `lib/rubrics.mjs` — deterministic rubric checks.
- `lib/devin-agent.mjs` — live agent bridge over the Devin CLI.
- `<suite>/suite.json` — cases, each with a rubric and a `fixtures/<case>.json` (`input`, `golden`, `negative`).

## Offline fixture mode

```bash
node evals/lib/runner.mjs --mode fixture --all
```

No network or API keys. Each golden output must pass its rubric and each negative output must fail it. Exits 0 on success, 1 on failure, 2 on usage errors.

## Live mode

The runner inlines the full contents of each suite's skill file into the prompt, so edits to `assets/skills/<name>/SKILL.md` directly affect live scores. Cases with JSON-parsed rubrics also receive an explicit JSON-only output instruction.

```bash
# All four suites with their default models from .factory/workflow.json:
EVALS_AGENT_COMMAND='["node","evals/lib/devin-agent.mjs"]' npm --prefix evals run live

# One suite with an explicit approved model, persisted report:
EVALS_AGENT_COMMAND='["node","evals/lib/devin-agent.mjs"]' \
  node evals/lib/runner.mjs --mode live --suite factory-spec \
  --model claude-sonnet-5.5 --output logs/factory-spec/run-1.json
```

Default models come from `.factory/workflow.json` (the agent step matching the suite name; the `workflow` suite uses the first agent step). Any `--model` must be in `security.approvedModels` of `.factory/config.json`; the verified Devin family slugs are `claude-sonnet-5.5`, `swe-2.1`, `gpt-6.2-sol`, `gemini-4-neon`, and `claude-haiku-5.5`.

The agent command receives the prompt on stdin and `EVALS_MODEL` in its environment, and may print plain text or JSON `{ "output": "...", "usage": {...} }`. Scores are always computed from rubrics; agent-supplied scores are ignored and missing usage is reported as `usageUnavailable`, never fabricated.

## Devin CLI bridge (`lib/devin-agent.mjs`)

Zero-dependency live bridge over `devin` (override the binary with `DEVIN_BIN`):

```
devin -p --model <id> --prompt-file <file> --export <atif.json> \
  --permission-mode <mode> --respect-workspace-trust false
```

- **Evals mode (default):** reads the case prompt on stdin and `EVALS_MODEL` from the environment, runs the session in a scratch directory (no repository context or hooks, so the skill prompt is measured in isolation), and prints `{ "output": ..., "usage"?: {...} }`.
- **Workflow mode (`--workflow`):** reads `SFACTORY_WORKFLOW_STEP_ID` / `SFACTORY_WORKFLOW_RUN_ID` / `SFACTORY_WORKFLOW_ISSUE` / `SFACTORY_READ_ONLY` from the environment, builds the prompt from the step's skill file and pinned model in `.factory/workflow.json`, runs in the repository root, and prints `{ "status": "ok", "summary": ..., "usage"?: {...} }` for `scripts/workflow/run-agent-step.mjs`:

```bash
export SFACTORY_WORKFLOW_AGENT_COMMAND='["node","evals/lib/devin-agent.mjs","--workflow"]'
node dist/cli.js workflow run --issue <n>
```

- **Usage honesty:** token totals come from the ATIF export `final_metrics` (falling back to summed per-step metrics). `costUsd` is copied verbatim when the export carries it; otherwise it is computed from the exact generation variant's published pricing (`devin models list --format json`). When the export has no token metrics, usage is omitted entirely and recorded as `usageUnavailable` — never estimated.
- **Permission mode:** evals mode defaults to `auto` (read-only tools only), workflow mode to `smart`; override with `DEVIN_PERMISSION_MODE`.
