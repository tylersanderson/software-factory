# Upgrading and downgrading

## Normal npm project upgrade

1. Read the release notes/changelog for the target version.
2. Install the exact version:

   ```bash
   npm install --save-dev --save-exact @tylersanderson/software-factory@<new-version>
   ```

3. Update the versioned `$schema` URL in `.factory/config.json` to the same release version. The schema is editor convenience, but a stale URL can validate against the wrong contract.
4. Check drift before writing:

   ```bash
   software-factory sync --check
   ```

5. Review release notes for intentional managed-file changes, then run:

   ```bash
   software-factory sync
   software-factory doctor
   ```

6. Review the diff, especially generated hook files, skills, `.factory/context.md`, and any backup entries.
7. Commit the package lock, config schema update, and regenerated managed files together.

## Global or non-Node installation

```bash
npm install --global @tylersanderson/software-factory@<new-version>
software-factory sync
software-factory doctor
```

If invoking through exact-version `npx --package`, update every documented/pinned invocation consistently.

## Drift and conflicts

A user-modified managed file is not silently overwritten. Inspect it first. If replacement is intentional, use:

```bash
software-factory sync --force
```

The original content is copied under `.factory/backups/` before replacement. If project customizations conflict with new managed content, prefer moving project intent into `.factory/config.json` or project-owned files rather than editing managed output.

## Downgrade and rollback

Downgrades are not a schema migration path. Restore the prior package version and the prior committed managed files/config together where possible. If only the package was changed, reinstall the prior exact version and run `sync --check` before deciding whether repair is safe.

For a broken mutation, use `software-factory recover` before retrying sync. For abandoning the integration, use `software-factory uninstall --dry-run` and then `uninstall` or `uninstall --include-config` after review.

## Post-upgrade validation

- `software-factory doctor` has no required failures.
- `.factory/context.md` renders the expected package-manager/direct commands.
- Configured agent hosts still discover skills and enforce hooks in a live smoke test.
- The editor schema URL loads for the released version.
