# Publishing and trusted publishing

This repository is prepared for npm trusted publishing with GitHub Actions OIDC. Trusted publishing cannot be configured until the package exists on npm, so the first release requires a short manual bootstrap.

## First release bootstrap

1. Ensure the npm account has two-factor authentication enabled.
2. Log in locally:

   ```bash
   npm login
   ```

3. Verify the package:

   ```bash
   npm ci
   npm run verify
   npm pack --dry-run
   ```

4. Publish the initial version manually:

   ```bash
   npm publish --access public
   ```

5. Configure the GitHub `npm-release` environment before enabling workflow publication. Require manual reviewer approval or another suitable deployment protection rule for that environment, and limit it to the release workflow/ref policy appropriate for the repository.

6. Configure trusted publishing. npm `11.15.0` or newer is required for `npm trust` management commands. The workflow downloads the exact npm 11.15.0 distribution tarball and verifies a hardcoded SHA-512 digest before using it; do not replace that mechanism with floating `latest`, unauthenticated `npm install -g npm`, or unpinned `npx` invocations. For the manual bootstrap, using exact `npm@11.15.0` from an already authenticated npm client is acceptable:

   ```bash
   npm install -g npm@11.15.0
   npm trust github @tylersanderson/software-factory \
     --repo tylersanderson/software-factory \
     --file publish.yml \
     --env npm-release \
     --allow-publish
   ```

   The npm trusted-publishing environment name must match the GitHub Actions `environment: npm-release` setting exactly.

7. Confirm the trust relationship:

   ```bash
   npm trust list @tylersanderson/software-factory
   ```

## Subsequent releases

1. Update `CHANGELOG.md` and package version using semver.
2. Open and merge a release preparation PR through the normal human review process.
3. Create a GitHub release/tag.
4. The publish workflow runs in the protected `npm-release` environment, validates that the release tag matches `package.json` (with or without a leading `v`), runs verification, and publishes with provenance:

   ```bash
   npm publish --access public --provenance
   ```

No long-lived npm token should be stored in GitHub secrets.

## Workflow supply-chain controls

The publish workflow intentionally:

- runs only for published GitHub releases (there is no unrestricted manual publishing dispatch);
- uses least-privilege `contents: read` plus OIDC `id-token: write` permissions;
- pins GitHub Actions by commit SHA;
- requires the protected `npm-release` environment;
- validates the release tag against `package.json` before publishing;
- downloads the exact npm CLI tarball with a hardcoded SHA-512 integrity check rather than installing a floating npm version;
- uses OIDC provenance rather than a long-lived npm token.

These repository settings cannot be proven by code alone. The owner must configure and periodically review the GitHub environment, branch/tag protection, npm trusted publishing entry, and account-level two-factor authentication.

## Versioning policy while pre-1.0

- breaking CLI/config/generated-file behavior should use a new minor version and clear changelog entry;
- patch versions are for backwards-compatible fixes;
- schema changes require explicit migration logic or a new `schemaVersion`.

Breaking surfaces include:

- CLI command names/options/output contracts;
- `.factory/config.json` semantics;
- generated file layout;
- hook behavior;
- public programmatic exports.

## Rollback and deprecation

Do not unpublish except in narrow npm-approved circumstances. Prefer:

1. publish a fixed patch;
2. deprecate bad versions with a clear message;
3. document migration steps in the changelog/release notes.
