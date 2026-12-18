# Security policy

## Supported versions

This package is pre-1.0. Only the latest published minor line is expected to receive security fixes. There is no backport or long-term-support commitment yet. Consumers should pin exact versions, review release notes, and upgrade deliberately according to [docs/compatibility.md](docs/compatibility.md).

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Report it privately through GitHub Security Advisories in this repository:

<https://github.com/tylersanderson/software-factory/security/advisories/new>

GitHub private vulnerability reporting must be enabled in repository settings; maintainers treat that setting as required project infrastructure. If the reporting form is unavailable, do not post exploit details publicly. Open only the dedicated minimal [security reporting unavailable issue](https://github.com/tylersanderson/software-factory/issues/new?template=security-contact.yml), without describing the vulnerability.

The same private channel is intentionally used for sensitive conduct reports; see `CODE_OF_CONDUCT.md`.

## What to include

Include only the information needed to reproduce and assess the issue:

- affected package version, commit, operating system, Node/git/gh versions, and agent host where relevant;
- reproduction steps or a minimal proof of concept;
- expected secure behavior and actual behavior;
- impact and attacker assumptions;
- whether exploitation requires a malicious project configuration, malicious PR/issue content, local access, a compromised agent, or only normal use;
- relevant logs with secrets, tokens, cookies, private keys, and personal data redacted.

Do not include real credentials or unnecessary personal data. Do not use a report to demand disclosure, payment, or a fixed deadline.

## Scope examples

Examples of issues in scope for this package include:

- a practical bypass of deterministic guard, PR trust, worktree ownership, or control-plane protections;
- secret leakage caused by factory environment filtering, copying, logging, or generated context;
- unsafe execution of PR-controlled setup or hook code despite documented fail-closed behavior;
- release artifact, provenance, staging, or package-content validation weaknesses in this repository;
- incorrect synchronization, uninstall, recovery, or atomic-write behavior with security impact;
- dependency/setup execution behavior that differs materially from the documented trust model.

Examples generally out of scope include:

- prompt injection that is inherent in public issue/PR text when the documented untrusted-input boundaries were followed;
- malicious configuration or destructive flags intentionally enabled by an operator;
- vulnerabilities in a consuming project's dependencies that are not introduced or exploitable through this package;
- attacks requiring already-compromised maintainer, npm, GitHub, or local user credentials;
- findings that require physical access, a compromised kernel, or control of the user's machine;
- theoretical guard bypasses with no practical impact beyond behavior already documented as accident prevention rather than sandboxing.

The maintainers may still appreciate hardening suggestions for out-of-scope scenarios, but they may be handled as public feature requests rather than private vulnerabilities.

## Response expectations

This is a small pre-1.0 project and cannot guarantee a formal service-level agreement. Maintainers aim to acknowledge reports within 7 days and provide an initial triage decision within 14 days when practical. Complex supply-chain, host-adapter, or cross-platform issues may take longer.

Please keep the report private while maintainers investigate. Disclosure timing should be coordinated after a fix is available, after maintainers confirm the issue is not exploitable as described, or after a mutually agreed date. Credit can be given in release notes when the reporter wants it.

## Safe harbor for good-faith research

Maintainers will not pursue or support legal action against researchers who:

- act in good faith and avoid privacy violations, data destruction, service disruption, or exploitation beyond what is necessary to demonstrate the issue;
- test only their own accounts, repositories, packages, and systems;
- report promptly and keep details confidential during coordinated investigation;
- comply with applicable law and platform terms.

This safe-harbor statement is not permission to access systems or data you do not own or control.

## Threat model summary

Software Factory coordinates coding agents and git operations. The most important risks are:

1. **Prompt injection** through issue, comment, PR, dependency, log, or web content;
2. **repository control-plane changes** that alter agent instructions, hooks, rules, settings, dependency/build control files, or CI automation;
3. **malicious setup commands or dependency lifecycle scripts** in untrusted PR worktrees, especially if dynamic execution bypasses configured isolation;
4. **checkout-controlled git hooks** and unsafe reuse of stale or ambiguous worktrees;
5. **accidental destructive git operations** such as force-push or direct base-branch pushes;
6. **secret leakage** through copied environment files, inherited child-process environments, or logged output;
7. **supply-chain compromise** of this package, consumer project dependencies, CI actions, or the npm publish pipeline.

Strict lifecycle validation, approval artifacts, isolated PR execution, and the exec guard are layered local controls. The guard in particular parses shell text, is accident prevention only, and can be bypassed by a determined or compromised agent. Approval artifacts are local operator records, not portable cryptographic proof. Docker/Podman isolation reduces exposure but is not a perfect sandbox. Use GitHub branch protection, release-tag rulesets, required reviews/checks, separate human/agent identities, least-privilege tokens, protected release environments, network egress control, and human review as actual security controls. npm publication additionally uses staged publishing so a maintainer must approve the exact staged artifact with two-factor authentication before it becomes public.

See `docs/security.md` for detailed guidance.
