# Support

## Where to ask

- **Bug reports:** open a GitHub issue using the [bug template](https://github.com/tylersanderson/software-factory/issues/new?template=bug.yml).
- **Feature requests:** open a GitHub issue using the [feature template](https://github.com/tylersanderson/software-factory/issues/new?template=feature.yml).
- **Maintenance or dependency work:** open a GitHub issue using the [maintenance template](https://github.com/tylersanderson/software-factory/issues/new?template=maintenance.yml).
- **Security vulnerabilities:** do not open a public issue. Use the private reporting instructions in [SECURITY.md](SECURITY.md).
- **Conduct concerns:** use the private reporting instructions in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Before opening an issue, check:

1. [README.md](README.md) for installation and workflow requirements;
2. [docs/troubleshooting.md](docs/troubleshooting.md) for known operational failures;
3. [docs/README.md](docs/README.md) for the complete documentation index;
4. existing open and closed issues.

## Support expectations

Software Factory is a small pre-1.0 open-source project. Support is best-effort and there is no guaranteed response time or service-level agreement. Clear reproduction steps, environment details, redacted doctor output, and focused issue scope make triage much more likely.

Only the latest published minor line is expected to receive fixes. There is currently no backport, long-term-support, or commercial-support commitment. The canonical compatibility, deprecation, and versioning rules are in [docs/compatibility.md](docs/compatibility.md). Downstream consumers should pin exact versions, review the changelog before upgrading, and treat beta agent-host adapters as requiring live validation in their own environment.

## What maintainers need for actionable reports

For bugs, include:

- software-factory version or commit;
- operating system and architecture;
- Node, git, GitHub CLI, and package-manager versions;
- agent host and host version where applicable;
- whether the problem occurred in the primary checkout, an issue worktree, a PR worktree, hook execution, sync/init/uninstall, or release/packaging;
- exact commands, expected behavior, actual behavior, and redacted logs.

Do not paste tokens, cookies, private keys, passwords, or proprietary code that is not needed for reproduction.
