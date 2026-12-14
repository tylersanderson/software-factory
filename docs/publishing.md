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

5. Configure trusted publishing. npm `11.15.0` or newer is required for `npm trust` management commands:

   ```bash
   npm install -g npm@11.15.0
   npm trust github @tylersanderson/software-factory \
     --repo tylersanderson/software-factory \
     --file publish.yml \
     --allow-publish
   ```

   If you use a GitHub Actions environment for release approval, add `--env <environment>` and configure the same environment in `publish.yml`.

6. Confirm the trust relationship:

   ```bash
   npm trust list @tylersanderson/software-factory
   ```

## Subsequent releases

1. Update `CHANGELOG.md` and package version using semver.
2. Open and merge a release preparation PR through the normal human review process.
3. Create a GitHub release/tag.
4. The publish workflow runs verification and publishes with provenance:

   ```bash
   npm publish --access public --provenance
   ```

No long-lived npm token should be stored in GitHub secrets.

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
