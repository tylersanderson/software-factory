# Upgrading and downgrading

The canonical pre-1.0 compatibility and deprecation rules are in [compatibility.md](compatibility.md). Exact-version pinning is the supported consumer posture.

## 0.3.0 readiness digest migration

Versions implementing ready specification digest binding fail closed in strict lifecycle mode for issues that were marked `factory:ready` before the feature existed. Those issues have no server-visible binding comment, so `issue inspect` reports `readySpecBinding.state: "missing"` and strict implementation/worktree creation is refused even though the ready label and label-event provenance may still be valid. For a legacy issue already in `factory:in-review`, implementation correctly remains closed, but merge-readiness and bounded CI-repair evidence still require the missing binding to be renewed. This is intentional rather than a silent dual-mode migration.

For each affected open issue:

1. review the current title and body in GitHub, including any edits made since the original approval;
2. run `sfactory issue mark-ready <issue-number>` personally in an interactive terminal — existing `factory:ready`, `factory:in-progress`, and `factory:in-review` states are supported for this renewal, so no lifecycle rollback is needed. For `factory:in-review`, renewal writes only the digest binding: it does not change the lifecycle label and does not make the issue implementation-eligible again;
3. confirm `sfactory issue inspect <issue-number> --json` reports `readySpecBinding.state: "matched"`. For `factory:ready`/`factory:in-progress`, confirm this before implementation or worktree creation; for `factory:in-review`, use the matched binding as lifecycle evidence for PR review, merge-readiness, and bounded CI repair while implementation remains closed.

Ordinary issue comments do not invalidate a binding. Title or body edits intentionally produce `mismatch` and require the same human re-approval path. Machine JSON additive fields under `readySpecBinding` are part of the pre-1.0 CLI contract evolution; automation that treats unknown additive fields as errors must be updated when upgrading.

## 0.3.0 conditional project-document entries

Existing plain-string `projectDocs` configuration remains valid and retains required-upfront semantics; no migration is needed when a project does not use conditional documents. Object entries with `retrieval`, `trigger`, and `cue` are additive input in schema version 1, but sfactory versions before conditional project-document support validate `projectDocs` as strings only and reject those objects. That rejection is an explicit vendored hook-runtime compatibility boundary for already-created worktrees. Coordinate the upgrade of every factory consumer before committing conditional entries. When committing object entries, also declare the machine-readable boundary feature:

```json
{
  "runtimeCompatibility": { "requiredFeatures": ["project-docs-object-form"] }
}
```

The declaration lets copied vendored hook runtimes distinguish this known newer input from malformed configuration and future additive parse failures without matching a feature-specific parser-message substring. It does not make older runtimes parse the form. Object-form configuration written before the declaration existed remains valid; current classifiers retain a structural legacy-boundary fallback, but new configuration should carry the declaration. Automation consuming normalized effective config (including `config show`) must also handle object-form entries even when the committed input uses plain strings.

Current vendored hook entrypoints in factory worktrees delegate guard/session evaluation to the trusted primary checkout runtime when vendored runtime package versions differ or the local runtime cannot parse project configuration (including compatibility skew), so that staleness does not require a branch merge before inspection. Legacy worktree copies created before this routing may still fail closed while parsing object-form `projectDocs`. Copies created before the machine-readable classification contract also cannot interpret `runtimeCompatibility` markers. If a hook denial reports vendored runtime/config compatibility skew, do not hand-edit `.factory/runtime/`, disable hooks, or start a merge merely to inspect. A human operator should run factory-managed sync against the worktree from the trusted primary checkout, using the exact CLI prefix from the project operating contract:

```bash
sfactory --cwd <issue-worktree> sync
sfactory --cwd <issue-worktree> doctor
```

The commands above are schematic. Hook and doctor recovery output renders exact copyable commands for the supported operator shell forms: a POSIX shell form (bash, zsh, or sh) on macOS/Linux, and separate PowerShell and Command Prompt (cmd) forms on Windows because the executing shell cannot be detected reliably. Use the rendered command for the shell you open rather than adapting quoting by hand. Review any sync conflicts rather than forcing them; after sync succeeds, restart the ownership, continuity, conflict-state, and upstream inspection workflow from the beginning. The sync writes factory-managed files in the issue worktree and does not execute dependency installation, build, test, setup, or arbitrary repository-controlled code.

## 0.3.0 compact issue-inspection output

`sfactory issue inspect <issue-number> --json` now defaults to the compact machine view and omits `issue.body`. Lifecycle and ownership automation should not need the specification body; update consumers that still need exact specification text to request it deliberately with `--json --view full`. The full view remains byte-exact JSON string output for the current GitHub title/body, and the ready digest calculation is unchanged.

## Normal npm project upgrade (linked install mode)

Projects with `"installMode": "linked"` (the auto-selected default for Node projects that depend on sfactory) resolve the hook runtime, skill prompts, schemas, and operating contract from the installed package. When hooks are disabled or a selected host lacks SessionStart support, linked sync still manages `.factory/context.md` as its on-disk fallback. Most upgrades are therefore just the dependency bump:

1. Read the release notes/changelog for the target version.
2. Install the exact version:

   ```bash
   npm install --save-dev --save-exact sfactory@<new-version>
   ```

3. Done in most cases — guard fixes, hook runtime changes, skill prompt improvements, schema updates, and context rendering take effect immediately. Verify with `sfactory doctor` if you want positive confirmation.
4. Run `sfactory sync` only when a release adds new skills or changes host hook shapes. SessionStart hook context prints a one-line drift advisory in exactly that situation, and unmodified factory hook entries upgrade cleanly without `--force` because `.factory/manifest.json` records their generated fingerprints.
5. Commit the package lock and any config updates together.

## Vendored-mode npm project upgrade

Projects without `installMode` (the vendored default for non-Node projects, global/npx usage, and older installations) copy managed files into the repository, so upgrades need one sync:

1. Read the release notes/changelog for the target version.
2. Install the exact version:

   ```bash
   npm install --save-dev --save-exact sfactory@<new-version>
   ```

3. Check drift before writing. A version-only manifest difference is not drift: if no managed file content changed, `sync --check` and `doctor` pass without any sync. Stale per-file content hashes are still drift even when the generated files themselves are already correct; sync refreshes `.factory/manifest.json` without rewriting those unchanged files:

   ```bash
   sfactory doctor
   sfactory sync --check
   ```

4. Review release notes for intentional managed-file changes, then sync and re-check provenance/readiness:

   ```bash
   sfactory sync
   sfactory doctor
   ```

5. Review the diff, especially generated hook files, skills, `.factory/context.md`, and any backup entries.
6. Commit the package lock, any config updates, and regenerated managed files (including `.factory/config.schema.json`) together.

## Switching install modes

Edit `"installMode"` in `.factory/config.json` to `"linked"` or `"vendored"` and run `sfactory sync`. Sync removes the obsolete runtime/schema/context tree as appropriate, rewrites host hook entries without `--force` when they are unmodified factory output, and installs the mode's files. Because `.factory/config.json` is project-owned, sync only warns when its `$schema` no longer matches the mode; run `sfactory sync --fix-schema` to update that reference explicitly (a backup is written first). In linked mode the correct reference is normally `../node_modules/sfactory/assets/schema/factory-config.schema.json`, adjusted for hoisted monorepo layouts; in vendored mode it is `./config.schema.json`.

## Global or non-Node installation

```bash
npm install --global sfactory@<new-version>
sfactory sync
sfactory doctor
```

If invoking through exact-version `npx --yes sfactory@<version>`, run the new exact version for the upgrade sync so the regenerated operating contract pins that same version. Unlike a local-dependency project, this version change is intentional managed-file drift even when every other generated file is unchanged. Never use a floating `npx sfactory` invocation.

## Drift and conflicts

A user-modified managed file is not silently overwritten. Inspect it first. If replacement is intentional, use:

```bash
sfactory sync --force
```

The original content is copied under `.factory/backups/` before replacement. If project customizations conflict with new managed content, prefer moving project intent into `.factory/config.json` or project-owned files rather than editing managed output.

Generated host hooks are reconciled by shape and recorded fingerprint. Entries matching the current generated shape — or the exact shape `.factory/manifest.json` records as previously generated — are owned by the package and updated automatically, so routine hook-shape upgrades do not require `--force`. Any factory-looking hook entry that matches neither is treated as a user customization or an unrecognized older generated shape and fails rather than being overwritten silently.

## Downgrade and rollback

Downgrades are not migrations. Restore the prior package version and the prior committed managed files/config together where possible. If only the package was changed, reinstall the prior exact version and run `sync --check` before deciding whether repair is safe.

For a broken mutation, use `sfactory recover` before retrying sync. For abandoning the integration, use `sfactory uninstall --dry-run` and then `uninstall` or `uninstall --include-config` after review.

## Post-upgrade validation

- `sfactory doctor` has no required failures.
- the operating contract (`.factory/context.md` or `sfactory context`, depending on install mode and host SessionStart support) renders the expected package-manager/direct commands.
- Configured agent hosts still discover skills and enforce hooks in a live smoke test.
- the active schema reference validates `.factory/config.json` locally: `.factory/config.schema.json` in vendored mode, or the installed package schema in linked mode; run `sfactory sync --fix-schema` if doctor reports a mode mismatch.
