# Publishing and trusted publishing

This repository uses npm trusted publishing with GitHub Actions OIDC and npm staged publishing. Automation may build, verify, attest, and stage a release artifact, but it must not make that artifact publicly installable by itself. A maintainer explicitly approves the staged package with npm two-factor authentication before publication.

Direct automated `npm publish` is intentionally prohibited. The trusted publisher should allow only `npm stage publish`.

## Release model

Every automated release must satisfy these rules:

- release tags use the canonical form `vX.Y.Z` exactly; bare `X.Y.Z` tags are rejected;
- the tag version exactly matches `package.json` and the root `package-lock.json` metadata;
- `CHANGELOG.md` contains a dated heading in the form `## X.Y.Z — YYYY-MM-DD`;
- the GitHub release prerelease flag matches the semver version;
- stable releases use dist-tag `latest`;
- prereleases use an approved channel derived from the first prerelease identifier: `alpha`, `beta`, `rc`, or `next`;
- the tagged commit is an ancestor of `origin/main`;
- the stable `verify-complete` CI check succeeded on the tagged commit;
- the candidate version has not already been published and is greater than the current relevant npm dist-tag;
- the exact tarball that was inspected and smoke-tested is the tarball staged with npm.

Mainline automated releases are deliberately strict. A lower-version backport must not accidentally become `latest`; such releases are outside the automated workflow until a deliberate multi-release-line policy exists.

## Consolidated release checklist

- [ ] Classify every merged change against [compatibility.md](compatibility.md), including CLI, machine JSON, config, generated files/manifests, hooks, skills/prompts, programmatic exports, and beta host adapters; choose the patch/minor version accordingly.
- [ ] Compose pending `changelog.d/` fragments into `CHANGELOG.md` as the dated release entry and review the rendered sections and migration notes.
- [ ] Update versioned documentation: README package references, `docs/migration.md`, upgrade/migration notes, and release-process docs affected by the change.
- [ ] Run `npm run release:preflight` and the full `npm run verify` locally.
- [ ] Open the release-preparation PR, receive human review, and wait for `verify-complete`.
- [ ] Merge through the normal human process.
- [ ] Optionally manually dispatch the publish workflow rehearsal with the canonical candidate tag, matching prerelease flag, and candidate notes; confirm artifact validation succeeds and staging is skipped.
- [ ] Create the GitHub release with canonical tag `vX.Y.Z`, the matching prerelease flag, and notes that mention the version and contain headings matching the changelog sections.
- [ ] Inspect workflow validation, artifact contents, SBOMs, digest, and pack-smoke evidence.
- [ ] Approve the protected `npm-release` environment only after that inspection.
- [ ] Compare the downloaded staged tarball digest with the workflow digest and re-check live registry state immediately before approval.
- [ ] Approve the staged package with npm interactive 2FA.
- [ ] Perform post-release consumer smoke validation and an upgrade-fixture validation before announcing adoption.

## Preparing a release

1. Update the package version without creating a git tag, for example:

   ```bash
   npm version 0.2.0 --no-git-tag-version
   ```

2. Compose pending changelog fragments into `CHANGELOG.md` as the dated release entry:

   ```bash
   npm run changelog:compose -- --date YYYY-MM-DD
   ```

   Pass `-- --version X.Y.Z` to override the `package.json` version. The maintainer runs this command: it validates `changelog.d/` fragments offline, renders them in deterministic order (canonical section order, then ascending fragment change id), inserts `## X.Y.Z — YYYY-MM-DD` as the newest entry, and removes the consumed fragment files. Review the rendered entry before committing; composition is deterministic and never resolves contradictory entries or rewrites published release history — editorial fixes are a human review step. Section order is `Breaking`, `Migration required`, `Security`, `Added`, `Changed`, `Deprecated`, `Fixed`, `Internal`; sections must be non-empty and `Breaking` requires `Migration required`. Contributors add fragments with each change (see [CONTRIBUTING.md](../CONTRIBUTING.md)); release preflight rejects malformed, duplicate, empty, or inconsistent fragments before composition.

3. Update every versioned consumer reference consistently: README package installation commands and `docs/migration.md`. Consumer configs reference the locally synced `.factory/config.schema.json`, so no schema URL edits are needed. Release validation fails if any scanned reference still points at another version.
4. Open a normal release-preparation PR and wait for human review and `verify-complete` to pass. CI also runs `npm run release:preflight`, which checks package/lock agreement, changelog development structure, and positive versioned documentation references without requiring a tag, network access, registry state, or GitHub release object.
5. Merge the PR through the normal human process.
6. Rehearse the publish workflow before creating the real release: manually dispatch `Publish` on the merged commit with the canonical candidate `tag_name` (`vX.Y.Z`), the matching boolean `prerelease` value, and optionally the candidate release notes. The run is labeled as a validation rehearsal. It performs the same metadata, ancestry, required-check, registry-order, verification, reproducible-artifact, artifact-inspection, and pack-smoke validation, but the protected staging job is impossible for manual dispatch and no npm authority is granted or used.
7. Create a GitHub release with tag `vX.Y.Z`. Set the GitHub prerelease flag only for semver prereleases. Use release notes that mention the version and contain headings matching the changelog entry sections.
8. The publish workflow validates the release, runs verification, rebuilds a clean release runtime after tests, creates and inspects the tarball, generates SBOMs, smoke-tests that exact tarball, uploads it as a workflow artifact, and writes its digest to the job summary.
9. A required reviewer approves the `npm-release` environment. This approval happens only after the artifact and summary exist.
10. The minimal privileged job downloads the artifact, verifies its SHA-256 digest, revalidates live npm registry ordering immediately before release actions, creates a GitHub artifact attestation, and runs:

```bash
npm stage publish ./<exact-tarball> --access public --tag <validated-dist-tag> --provenance --json
```

11. The maintainer inspects the staged package and approves it with npm 2FA, either on npmjs.com or with:

```bash
npm stage view <stage-id>
npm stage download <stage-id>
npm stage approve <stage-id>
```

Before approval, compare the SHA-256 digest of the downloaded staged tarball with the artifact digest in the workflow summary. Do not approve a mismatch. Immediately before approval, also re-check live registry state:

```bash
npm view sfactory versions dist-tags --json
```

Confirm that the staged version is still unpublished, still greater than the relevant current dist-tag, and still the intended newest release. If another version or dist-tag movement has moved registry state ahead, reject the stage rather than approving an accidental rollback. The workflow job summary contains the stage ID, artifact digest, dist-tag, registry inspection command, and approval commands for the specific run.

## Pipeline privilege boundaries

The publish workflow is split into two jobs:

- `build-release` has no `environment` and no `id-token: write`. It may check out source, install dependencies, build, test, cleanly rebuild, validate, pack, inspect, generate SBOMs, and upload the artifact.
- `stage-release` uses the protected `npm-release` environment and has `id-token: write`. It does not check out project source, install project dependencies, build, or run tests. It downloads the fixed artifact, verifies its digest, revalidates live npm registry ordering, attests it, and stages it.

This layout prevents dependency, build, and test code from executing while npm trusted-publishing OIDC authority is available. The artifact digest confirms that the privileged job stages the same bytes produced by the unprivileged build job. This is accident prevention and supply-chain risk reduction, not proof that reviewed source code is correct.

## First-release bootstrap

Trusted publishing cannot be configured until the package exists on npm. The package currently requires a one-time manual bootstrap. npm `11.15.0` or newer is required for `npm trust` and `npm stage` management commands; use npm `11.21.3` locally if the local Node version does not satisfy the newer workflow npm's engine range.

1. Enable two-factor authentication on the npm account.
2. Log in locally with `npm login`.
3. Verify the release candidate locally:

   ```bash
   npm ci --ignore-scripts --no-audit --no-fund
   npm run verify
   ```

4. Create and stage the initial tarball manually:

   ```bash
   node scripts/create-release-artifact.mjs
   node scripts/pack-smoke.mjs release-artifact-output/sfactory-<version>.tgz
   npm stage publish ./release-artifact-output/sfactory-<version>.tgz --access public --tag latest
   ```

   When the first staged package creates a package that did not previously exist, npm creates a public `0.0.0-stage` placeholder while the real staged version remains private pending approval.

5. Configure the trusted publisher with stage-only permission:

   ```bash
   npm trust github sfactory \
     --repo tylersanderson/software-factory \
     --file publish.yml \
     --env npm-release \
     --allow-stage-publish
   ```

   Do not pass `--allow-publish` to the CI trusted publisher.

6. Confirm the relationship:

   ```bash
   npm trust list sfactory
   ```

7. Decide the bootstrap stage's fate. **Do not reject it as a matter of routine.** The `0.0.0-stage` placeholder is not an independent published version: rejecting the only staged version unpublishes the entire package entry, which both removes any trusted-publisher configuration value and triggers npm's anti-typosquatting lock — the package name then cannot be republished by anyone, including CI, for 24 hours. A pure-CI first release is therefore not achievable by staging-then-rejecting. The supported bootstrap outcome is to approve the manually staged tarball as the real first release after inspecting it (ideally after confirming its digest matches a rehearsed CI build of the same commit):

   ```bash
   npm stage list sfactory
   npm stage approve <bootstrap-stage-id>
   ```

   Rejecting the stage remains correct only when the tarball itself must not ship (for example, a defect was found). If that happens, expect the package entry to be unpublished and the name to be locked for 24 hours; re-stage only after the lock expires.

   Whichever outcome applies, configure trusted publishing before or immediately after the manual approval, record which bootstrap path was used in the release notes, and use staged CI for every later release.

8. After trusted staging works, require interactive 2FA and disallow token publishing:

   ```bash
   npm access set mfa=publish sfactory
   ```

No long-lived npm token should be stored in GitHub secrets.

## Required external GitHub and npm settings

These controls cannot be proven or installed by repository files alone. The maintainer must configure and periodically review them.

### GitHub branch protection for `main`

- require pull requests;
- require at least one approving review and code-owner review;
- dismiss stale reviews when new commits are pushed;
- require conversation resolution;
- require the stable `verify-complete` status check;
- require branches to be up to date when practical;
- restrict direct pushes, block force pushes, and block branch deletion;
- include administrators where the plan/repository policy allows;
- prefer linear history.

### GitHub tag protection

Create a ruleset for `refs/tags/v*` that:

- restricts tag creation to maintainers/admins or another explicit release actor set;
- prevents updates/force moves and deletion of release tags;
- cannot be bypassed casually.

### GitHub `npm-release` environment

- require one or more reviewers;
- enable prevention of self-review where practical;
- restrict deployments to selected tags matching `v*`;
- do not store long-lived npm tokens in environment secrets.

### npm package settings

- maintainer account 2FA enabled;
- trusted publisher exactly matching repository `tylersanderson/software-factory`, workflow file `publish.yml`, and environment `npm-release`;
- trusted publisher permission limited to stage publishing;
- `npm access set mfa=publish sfactory` enabled after trusted staging is proven;
- periodically review `npm trust list sfactory` and package collaborators.

`.github/CODEOWNERS` covers repository automation, release scripts, package metadata, community intake/moderation files, packaged prompt/template/schema assets, security documentation, and high-risk guard/trust/worktree/hook/sync logic. It is effective only when code-owner review is enabled in branch protection.

## Failure recovery

- **Failure before staging:** fix the cause on a reviewed branch, merge it, and create a new release or re-run the failed workflow when the same commit is still correct.
- **Ambiguous failure during `npm stage publish`:** do not assume nothing was staged. Inspect `npm stage list sfactory` or the npmjs.com staged-packages page before retrying. Staged versions share the same version uniqueness namespace as published versions.
- **Defective staged artifact:** reject the staged package. If it was never approved or published, the same version may be staged again after correcting the pipeline inputs. If it was approved/published, never reuse that version; publish a new patch or prerelease.
- **Bad published version:** do not unpublish except in narrow npm-approved circumstances. Publish a fixed patch, deprecate the bad version with a clear message, and document migration steps.
- **Checksum mismatch:** reject the run and investigate the artifact pipeline. Do not stage a tarball whose digest differs from the reviewed build output.

## Versioning, cadence, and backports

While the package is pre-1.0:

- breaking CLI/config/generated-file behavior should use a new minor version and a clear changelog entry;
- patch versions are for backwards-compatible fixes;
- there is no fixed release cadence; releases occur when reviewed changes justify them;
- only the latest minor line is expected to receive fixes;
- backports are exceptional manual maintainer operations and are not supported by the automated mainline release workflow.

Breaking surfaces include CLI command names/options/human output contracts, machine-readable JSON envelopes and structured error behavior, `.factory/config.json` semantics, generated file layout/reconciliation and manifest provenance, hook wire behavior, skill/prompt workflow semantics and invocation names, and public programmatic root exports. The canonical surface definitions and deprecation rules are in [compatibility.md](compatibility.md). Revisit this policy before stable 1.0 or before maintaining multiple release lines.

## Release tooling and artifact transparency

The workflow downloads an exact npm CLI tarball and verifies a hardcoded SHA-512 digest before use. The weekly extended compatibility workflow checks whether the supported npm 12.x pin is stale. A maintainer can update the pin in a reviewable PR with:

```bash
node scripts/update-release-tooling.mjs
```

Major npm upgrades require deliberate compatibility review rather than automatic advancement.

The release artifact upload contains the exact tarball, SHA-256 checksums, a runtime SPDX SBOM, and a build CycloneDX SBOM. The reviewer should inspect those files before approving the `npm-release` environment. The exact tarball also receives npm provenance/publish attestations through trusted publishing and a GitHub artifact attestation in the privileged job.

The package-artifact inclusion policy is intentionally narrow: root metadata is limited to `README.md`, `LICENSE`, `SECURITY.md`, `CHANGELOG.md`, and `package.json`; packaged assets must match the explicit reviewed asset list in `scripts/release-artifact-utils.mjs`; `dist` may contain only compiled `.js` runtime files and `.d.ts` type declarations. Source maps, declaration maps, TypeScript sources, tests, examples, docs, CI configuration, lockfiles, hidden files, and credential-like files are rejected even if npm file-selection behavior changes. The workflow artifact upload is temporary reviewer evidence; npm registry integrity plus persistent npm/GitHub attestations are the long-term consumer verification mechanism.

## Consumer verification

Consumers should install exact versions rather than mutable latest resolution when pinning is appropriate:

```bash
npm install --save-exact sfactory@X.Y.Z
```

After installing dependencies, verify registry signatures and available provenance attestations with a current npm CLI:

```bash
npm audit signatures
npm audit signatures --json --include-attestations
```

To inspect the GitHub artifact attestation for the exact released tarball, download that tarball without executing package scripts and verify it against this repository:

```bash
npm pack sfactory@X.Y.Z --ignore-scripts
gh attestation verify ./sfactory-X.Y.Z.tgz --repo tylersanderson/software-factory --signer-workflow tylersanderson/software-factory/.github/workflows/publish.yml --source-ref refs/tags/vX.Y.Z
```

On npmjs.com, the package provenance check links to the source commit, workflow file, build environment, and public transparency ledger. Provenance and attestations prove where and how the tarball was produced; they do not prove that the code is correct or safe. Review the changelog and package contents as normal supply-chain diligence.

## Distribution and package identity

The pre-1.0 distribution decision is a zero-runtime-dependency unscoped npm package named `sfactory` with a Node.js 22.14+ floor. The unscoped name is intentional: the package owns its CLI invocation namespace directly, so exact-version `npx sfactory@<version>` invocations resolve to this project without a scope qualifier. Alternatives considered include a scoped package name, a future organization scope, a lower Node floor, and signed standalone binaries. Those alternatives are deferred because they add namespace, compatibility, signing, or support complexity without enough adoption evidence. Documentation and generated fallback commands must always use exact-version pins; never instruct users to resolve a floating or `latest` version.

The package intentionally keeps zero runtime dependencies and no lifecycle scripts, including `prepack`. Release artifact creation always performs two independent clean builds, packs each result with `--ignore-scripts`, requires identical tarball SHA-256 digests, and structurally inspects the final tarball. Because repository `.npmrc` also sets `ignore-scripts=true`, a lifecycle-based build hook would be skipped during local packing and could create a misleading artifact; explicit build steps are therefore intentional rather than redundant. Contributors and release automation should use `npm run verify` (or `npm run build` followed by the release-artifact scripts), not rely on bare `npm pack` to build output.

## Post-release adoption verification

After the staged release is approved and visible, perform a consumer verification pass before announcing adoption:

1. `npm view sfactory@<version>` returns metadata.
2. `npx --yes sfactory@<version> --version` prints the exact version.
3. Installing the package in a clean Node fixture creates a runnable `node_modules/.bin/sfactory` with no lifecycle-script execution.
4. The npm package page renders README documentation links acceptably.
5. A clean fixture can follow the README through init, doctor, labels, `factory-spec`, and `factory-run` without maintainer-only knowledge.
