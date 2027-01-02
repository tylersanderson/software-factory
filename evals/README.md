# Stage 3 evals

Self-contained evaluation workspace for the judged skills (`factory-spec`, `factory-run`, `factory-review`) and the end-to-end chain in `.factory/workflow.json` (`workflow`). It has no dependencies and is excluded from the root `package.json` dependencies and `files`.

## Layout

- `lib/runner.mjs` — pure Node ESM runner.
- `lib/rubrics.mjs` — deterministic rubric checks.
- `<suite>/suite.json` — cases, each with a rubric and a `fixtures/<case>.json` (`input`, `golden`, `negative`).

## Offline fixture mode

```bash
node evals/lib/runner.mjs --mode fixture --all
```

No network or API keys. Each golden output must pass its rubric and each negative output must fail it. Exits 0 on success, 1 on failure, 2 on usage errors.

## Live mode

```bash
EVALS_AGENT_COMMAND='["my-agent","--stdin"]' node evals/lib/runner.mjs --mode live --suite factory-spec --model claude-sonnet-4-6
```

The model must be in `security.approvedModels` of `.factory/config.json`. The command receives the prompt on stdin and `EVALS_MODEL` in its environment, and may print plain text or JSON `{ "output": "...", "usage": {...} }`. Scores are always computed from rubrics; agent-supplied scores are ignored and missing usage is reported as `usageUnavailable`, never fabricated.
