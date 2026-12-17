# Security policy

## Supported versions

This package is pre-1.0. Security fixes are applied to the latest published minor version when practical.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Report it privately through GitHub Security Advisories in this repository, or contact the maintainer through the contact information on their GitHub profile.

Include:

- affected version;
- reproduction steps;
- impact;
- whether exploitation requires a malicious project configuration, malicious PR/issue content, local access, or only normal use.

## Threat model summary

Software Factory coordinates coding agents and git operations. The most important risks are:

1. **Prompt injection** through issue, comment, PR, dependency, log, or web content;
2. **repository control-plane changes** that alter agent instructions, hooks, rules, settings, or CI automation;
3. **malicious setup commands or dependency lifecycle scripts** in untrusted PR worktrees;
4. **checkout-controlled git hooks** and unsafe reuse of stale or ambiguous worktrees;
5. **accidental destructive git operations** such as force-push or direct base-branch pushes;
6. **secret leakage** through copied environment files, inherited child-process environments, or logged output;
7. **supply-chain compromise** of this package, consumer project dependencies, CI actions, or the npm publish pipeline.

The exec guard is accident prevention only. It parses shell text and can be bypassed by a determined or compromised agent. Use GitHub branch protection, release-tag rulesets, required reviews/checks, least-privilege tokens, protected release environments, and human review as actual security controls. npm publication additionally uses staged publishing so a maintainer must approve the exact staged artifact with two-factor authentication before it becomes public.

See `docs/security.md` for detailed guidance.
