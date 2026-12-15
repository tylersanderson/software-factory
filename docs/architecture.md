# Architecture

## Design goal

The package separates deterministic machinery from prompt workflow:

- **core** — git/worktree/config/guard behavior that can be tested;
- **CLI** — command orchestration and output;
- **hook entrypoints** — thin adapters to Devin's hook protocol;
- **sync** — installation, ownership, drift detection, and upgrades;
- **assets** — skills, templates, and schema distributed with the package.

This separation prevents prompt files from being the only enforcement mechanism.

## Runtime dependency policy

The package intentionally has zero runtime dependencies. Benefits:

- smaller supply-chain surface;
- easier installation in non-Node projects;
- hook runtime can be committed into consumers without bundling dependencies;
- fewer upgrade conflicts.

Use Node built-ins where practical. Development-only tooling may use dependencies.

## Hook runtime copying

Consumers commit `.factory/runtime/`, containing only the compiled core/hook JavaScript needed at runtime. This means hooks work even before `npm install` in the consuming repository and behavior is visible in code review.

`.factory/runtime/package.json` contains:

```json
{ "type": "module" }
```

This nested package boundary is essential because consumers may be CommonJS, ESM, or non-Node projects.

## Managed-file ownership

`sync` treats these as exact managed directories:

- `.factory/runtime/`
- `.agents/skills/factory-spec/`
- `.agents/skills/factory-run/`
- `.agents/skills/factory-triage/`
- `.agents/skills/factory-review/`

Hashes are recorded in `.factory/manifest.json`. A file modified after installation conflicts rather than being silently overwritten. `--force` is an explicit override.

Merged files are different:

- `.devin/hooks.v1.json` preserves unrelated hooks;
- `AGENTS.md` updates only a marked factory block;
- `package.json` scripts are optional aliases. Because the file is user-owned, conflicting custom or legacy alias values are reported rather than overwritten.

## Trust boundaries

- git/GitHub identifiers and branch names are passed using argument arrays, not shell interpolation;
- configured setup commands are trusted project configuration and may execute arbitrary code;
- setup commands use explicit executable/argv or explicit shell forms, filtered environments, timeouts, and sanitized bounded error output;
- PR checkout is restricted by author trust policy and fails closed for control-plane modifications or checkout-controlled hooks;
- PR setup defaults to `never` because PR-controlled dependency code is untrusted;
- files inside PR worktrees are evidence, not authority, and must not become a new agent project root;
- issue/PR text is prompt input, not authority;
- atomic managed-file writes use unpredictable exclusive temporary files and reject symlinked managed trees;
- the guard is accident prevention, not sandboxing.

## Programmatic API

The root export intentionally exposes a small surface: config validation/loading, naming helpers, and port calculation. The CLI is the primary interface while the package is pre-1.0.
