# Maintainers

The current maintainer and code owner is `@tylersanderson`.

This is a small pre-1.0 project. Until additional maintainers are added, governance is intentionally simple: the maintainer makes final decisions after reviewing evidence, contributor feedback, compatibility impact, and the project's safety invariants. This file documents those responsibilities so review does not depend solely on memory.

## Maintainer responsibilities

Maintainers are responsible for:

- preserving the human-only merge boundary;
- keeping direct base-branch pushes and agent-initiated merges blocked both locally where practical and through GitHub protection;
- reviewing high-risk changes before merge;
- triaging security and conduct reports privately;
- cutting and approving releases according to [docs/publishing.md](docs/publishing.md);
- keeping documentation, examples, schema, generated assets, tests, and changelog entries consistent with behavior;
- classifying compatibility, deprecation, and migration impact according to [docs/compatibility.md](docs/compatibility.md);
- periodically reviewing external GitHub/npm settings.

## High-risk review areas

Require explicit maintainer attention for changes to:

- `.github/workflows/`, Dependabot configuration, release scripts, package metadata, and publishing documentation;
- `.github/CODEOWNERS` and community intake templates;
- `assets/skills/`, `assets/templates/`, and `assets/schema/`, because they become downstream prompt/control-plane inputs;
- `src/hooks/`, guard/trust/control-plane/worktree/process-environment/output-safety/filesystem-safety logic, and `src/sync/`;
- agent instruction files and generated context behavior;
- secret filtering, setup commands, PR trust policy, destructive git operations, and recovery behavior;
- public CLI/config/schema/machine-output compatibility.

`.github/CODEOWNERS` is documentation and routing metadata only until GitHub branch protection requires code-owner review. The external setting must remain enabled.

## Maintainer review checklist

For high-risk PRs, verify:

1. the change preserves human-only merge and does not weaken GitHub branch protection;
2. prompt-injection and PR-worktree trust boundaries remain explicit;
3. secrets and ambient environment variables are filtered/redacted appropriately;
4. destructive git operations require intentional operator action;
5. generated output and schema changes are versioned and migration-aware; for post-`0.1.0` releases, whenever a canonical generated host-hook shape changes, register the previous exact generated shape as legacy in the same PR and cover it with a fixture test;
6. tests are offline, deterministic, and cover the changed behavior;
7. docs, examples, skills, templates, schema, CLI reference, and changelog are synchronized;
8. package artifact inclusion remains explicit and minimal;
9. release automation does not acquire unnecessary authority;
10. any newly documented security claim is supported by implementation and tests.

## External settings checklist

These controls cannot be proven by repository files alone. Review them before public release and periodically afterward:

- GitHub private vulnerability reporting is enabled;
- `main` requires pull requests, human review, code-owner review, conversation resolution, and the stable `verify-complete` check;
- direct pushes, force pushes, and branch deletion are blocked;
- release tags matching `refs/tags/v*` are protected;
- the `npm-release` environment requires reviewer approval and is restricted to release tags;
- the npm trusted publisher exactly matches this repository, `publish.yml`, and `npm-release`, with stage-only permission;
- npm publishing requires interactive two-factor approval and no long-lived npm token is stored in GitHub secrets;
- repository labels required by the factory workflow exist, including type labels `bug`, `enhancement`, and `maintenance`.

## Becoming a maintainer

There is no formal maintainer expansion process yet. A future process should require sustained high-quality contributions, demonstrated understanding of the trust model, careful review judgment, and explicit agreement to the security and release responsibilities above.
