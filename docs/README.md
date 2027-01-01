# Software Factory documentation

> _sfactory, the satisfactory software factory._

Recommended reading order for a new adopter:

1. [Project README](../README.md) — install and complete the first `factory:draft` to PR run.
2. [Factory workflow](workflow.md) — labels, skills, worktrees, verification, review, and human merge.
3. [Configuration reference](configuration.md) — every `.factory/config.json` field and the bounded local override.
4. [First PR walkthrough](first-pr-walkthrough.md), [polyglot adoption](polyglot-adoption.md), or [team rollout](team-rollout.md) for task-oriented onboarding.
5. The page for your adoption path:
   - [Agent host setup](host-setup.md) for Devin or another coding-agent host;
   - [Manual CLI operation](manual-operator.md) for humans and core-only use.
6. [CLI reference](cli.md) when scripting or debugging commands.
7. [Managed-file ownership](ownership.md) before editing generated files.
8. [Compatibility and deprecation](compatibility.md), [upgrading](upgrading.md), [troubleshooting](troubleshooting.md), and [security guide](security.md) for operations and risk decisions.

Additional references:

- [Architecture](architecture.md) — design boundaries and trust model implementation.
- [Guardrail inventory](GUARDS.md) — every active guardrail, its test coverage, and known limits.
- [Human punch-out points](PUNCHOUT.md) — where control returns to a human and why failures cannot.
- [Programmatic API](api.md) — pre-1.0 unstable TypeScript export surface and usage hazards.
- [Migration](migration.md) — migration and adoption into an existing project.
- [Platform support](platform-support.md) — OS, shell, and filesystem compatibility matrix and boundaries.
- [Integration test timeout budgets](testing-timeouts.md) — hosted-platform timeout policy and process-heavy test audit.
- [Publishing](publishing.md) — maintainer-only release process.
- [Glossary](glossary.md) — workflow terminology.
- [Examples](../examples/) — annotated project configurations.

Project community references:

- [Contributing](../CONTRIBUTING.md) — setup, tests, PR, changelog, and review expectations.
- [Support](../SUPPORT.md) — support channels and best-effort pre-1.0 expectations.
- [Maintainers](../MAINTAINERS.md) — ownership and high-risk review responsibilities.
- [Security policy](../SECURITY.md) — private vulnerability reporting and coordinated disclosure.
- [Code of conduct](../CODE_OF_CONDUCT.md) — participation, reporting, and enforcement expectations.
