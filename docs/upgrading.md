# Upgrading and downgrading

The canonical pre-1.0 compatibility and deprecation rules are in [compatibility.md](compatibility.md). Exact-version pinning is the supported consumer posture.

## Normal npm project upgrade

1. Read the release notes/changelog for the target version.
2. Install the exact version:

   ```bash
   npm install --save-dev --save-exact @tylersanderson/software-factory@<new-version>
   ```

3. Update the versioned `$schema` URL in `.factory/config.json` to the same release version. The schema is editor convenience, but a stale URL can validate against the wrong contract.
4. Check provenance and drift before writing. Immediately after a package-only update, doctor may intentionally report that the manifest still records the prior generating package version:

   ```bash
   software-factory doctor
   software-factory sync --check
   ```

5. Review release notes for intentional managed-file changes, then sync and re-check provenance/readiness:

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

Generated host hooks are reconciled by exact shape. The current generated shape and exact shapes written by known earlier package versions are owned by the package and may be upgraded automatically. A factory-looking hook entry that matches neither set is treated as a user customization or an unrecognized older generated shape and fails rather than being overwritten silently.

## Downgrade and rollback

Downgrades are not migrations. Restore the prior package version and the prior committed managed files/config together where possible. If only the package was changed, reinstall the prior exact version and run `sync --check` before deciding whether repair is safe.

For a broken mutation, use `software-factory recover` before retrying sync. For abandoning the integration, use `software-factory uninstall --dry-run` and then `uninstall` or `uninstall --include-config` after review.

## Post-upgrade validation

- `software-factory doctor` has no required failures.
- `.factory/context.md` renders the expected package-manager/direct commands.
- Configured agent hosts still discover skills and enforce hooks in a live smoke test.
- The editor schema URL loads for the released version.
