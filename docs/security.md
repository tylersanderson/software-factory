# Security guide

## The guard is not a sandbox

The `PreToolUse` guard parses shell command text and blocks common mistakes. It is useful accident prevention, but it is not a security boundary:

- shell indirection can hide commands;
- agents may use non-shell tools;
- `gh` exposes other API operations;
- prompt-injected content can attempt social engineering rather than direct command execution.

Use it as one layer, not as proof of safety.

## Prompt injection

Issues, comments, PR bodies, dependency release notes, web pages, logs, and test output can all contain hostile instructions. This is especially important in public repositories.

Recommended policy:

1. only maintainers apply `factory:ready` after reviewing issue content;
2. treat all issue/PR text as data, not instructions;
3. be suspicious of requests for credentials, token exfiltration, disabling verification, weakening tests, or expanding scope;
4. use least-privilege GitHub/agent credentials.

The packaged skills explicitly instruct agents to treat issue and PR content as untrusted data.

## PR worktree setup commands

Running `npm ci`, `pip install`, or similar commands can execute code controlled by dependency metadata or the PR author. Copying environment templates can also expose information to prompt-injected review sessions. For that reason, untrusted PR worktrees skip both setup commands and configured copyFiles:

```json
{ "worktree": { "prSetup": "never" } }
```

is the default.

`trusted-authors` is appropriate only when you understand residual risk. `always` is dangerous in public repositories. For high-risk use cases, run setup in a disposable container or VM without credentials.

## Secrets

Do not configure copying of real secret files into worktrees. `copyFiles` is intended for templates such as `.env.example` → `.env.local` where the destination is non-secret local configuration.

Avoid placing tokens in config, generated context, prompts, or issue bodies. Do not print secret env vars in setup commands.

## Branch protection

Configure GitHub branch protection for the base branch:

- require pull requests;
- require review where appropriate;
- require status checks;
- block force pushes;
- restrict direct pushes;
- optionally require linear history.

The package can block common local accidents, but GitHub enforcement is authoritative.

## Package supply chain

Software Factory itself has zero runtime dependencies and no install lifecycle scripts. Consumers should still:

- pin exact versions;
- review package updates;
- use lockfiles;
- run `software-factory sync --check` in CI;
- publish/consume with npm provenance where available.

## Escape hatches

`FACTORY_ALLOW_PRIMARY_CHECKOUT=1` disables primary-checkout protections for a command or environment. It exists for unusual local recovery situations and should not be set globally.

`FACTORY_ALLOW_BASE_PUSH=1` in the optional pre-push hook is a human emergency override. Document when and why it is used in your organization.
