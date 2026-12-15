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

1. **Prompt injection** through issue, comment, PR, dependency, or web content;
2. **malicious setup commands or dependency lifecycle scripts** in untrusted PR worktrees;
3. **accidental destructive git operations** such as force-push or direct base-branch pushes;
4. **secret leakage** through copied environment files or logged output;
5. **supply-chain compromise** of this package or consumer project dependencies.

The exec guard is accident prevention only. It parses shell text and can be bypassed by a determined or compromised agent. Use GitHub branch protection, required reviews/checks, least-privilege tokens, and human review as actual security controls.

See `docs/security.md` for detailed guidance.
