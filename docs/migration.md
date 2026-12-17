# Migration guide

This guide migrates an existing repository to Software Factory or replaces a previously hand-copied factory implementation.

## Fresh migration

1. Install the package as an exact-version dev dependency in Node projects:

   ```bash
   npm install --save-dev --save-exact @tylersanderson/software-factory@0.1.0
   ```

   For non-Node projects, use an exact-version global installation or `npx --package` invocation.

2. Initialize:

   ```bash
   npx --package @tylersanderson/software-factory@0.1.0 software-factory init --yes --verify-command "npm run verify"
   ```

3. Review `.factory/config.json`. In particular configure:

   - `agents.targets` (`devin`, beta host adapters, `manual`, or none/core-only);
   - `verifyCommand` (required by doctor; use the real project command, not a placeholder);
   - project documents;
   - high-risk paths;
   - safe copy/setup behavior;
   - PR setup trust policy.

4. Run:

   ```bash
   software-factory sync
   software-factory doctor
   software-factory labels create
   ```

5. Review and commit all generated files.

6. Validate the actual lifecycle with a small issue: create it with `--label spec:draft`, invoke `factory-spec`, confirm the specification, and invoke `factory-run` only after the issue is labeled `factory:ready`.

7. Add `software-factory sync --check` to CI if you want managed-drift detection.

## Replacing a hand-copied implementation

If a repository already has local scripts such as `scripts/factory/worktree.sh`, local guard/session hook files, or hand-copied factory skills:

1. inventory project-specific behavior before deleting anything;
2. move dependency/update gotchas into the configured maintenance notes file;
3. move framework/test/architecture rules into project docs listed in `projectDocs`;
4. configure equivalent copy/setup behavior in `.factory/config.json`;
5. run `software-factory sync`;
6. update hook references to `.factory/runtime/hooks/` through the generated host hook configuration (`.devin/hooks.v1.json`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.windsurf/hooks.json`, or `.gemini/settings.json`);
7. preserve existing npm script names as aliases if contributors know them;
8. compare generated skills with local copies and move only project-specific additions into project-owned docs;
9. remove legacy copies only after the package-backed worktree, hook, and verification flows pass;
10. open the migration as a PR and let a human merge it.

## Migrating config schema v1 to v2

Schema v2 is a breaking security-oriented format change. A v1 config is rejected with a migration error rather than being interpreted with unsafe legacy semantics.

### Setup command strings

Replace each v1 `command` entry with structured executable/argv form when possible:

```json
{
  "executable": "npm",
  "args": ["ci"],
  "ifFileExists": "package-lock.json",
  "ifMissing": "node_modules"
}
```

If shell behavior is genuinely required, make that choice visible with `shellCommand`:

```json
{ "shellCommand": "npm ci --ignore-scripts" }
```

`args` is not valid with `shellCommand`. Consider adding `timeoutSeconds` and an explicit minimal `passEnv` list. Setup commands no longer receive the full ambient environment.

### PR checkout and control-plane policy

Schema v2 adds `worktree.prCheckout`, defaulting to `trusted-authors`. `trustedPrAuthors` now controls checkout eligibility as well as setup eligibility, while `prSetup` remains separately defaulted to `never`.

PRs that modify agent/control-plane files require explicit human review and `--allow-control-plane-changes`. Unknown authors require `--allow-untrusted` unless the project intentionally uses `any-author`. Do not put these flags in generated automation as a blanket bypass.

### Init copy/setup behavior

`init --yes` no longer silently accepts detected `.env.example` copying or `npm ci` setup. Add positive `--copy-config` and/or `--setup-commands` flags only after deciding those behaviors are safe for the project.

### Tracked hooks and PR checkout

A relative or checkout-controlled `core.hooksPath` (including tracked `.githooks`) causes PR worktree creation to fail closed. Keep tracked hooks for trusted issue workflows if desired, but move hooks outside repository-controlled content or remove the setting before using PR worktrees.

## Migrating config schema v2 to v3

Schema v2 is still accepted as legacy input. Loading it produces a normalized schema v3 config with these defaults:

```json
{
  "agents": {
    "targets": ["devin"],
    "hooks": true,
    "skills": true,
    "instructions": true
  },
  "provider": { "type": "github", "remote": "origin", "fetch": true },
  "layout": {
    "worktreeParent": "..",
    "issueName": "{repo}-wt-{number}",
    "prName": "{repo}-wt-pr-{number}"
  },
  "ports": { "primary": 3100, "issueBase": 3101, "prBase": 3201, "modulo": 90 }
}
```

Those defaults preserve the v2 Devin-first behavior. To migrate explicitly, edit `.factory/config.json`, set `schemaVersion` to `3`, review/write the sections above, and run `software-factory sync`.

Breaking generated-output changes in v3 include:

- host integrations are selected instead of Devin files being unconditional;
- non-Devin beta adapters may install host-specific hook and skill files;
- core-only installations use an empty `agents.targets` array;
- worktree JSON output exposes structured `nextAction` rather than a host-specific slash-command string;
- `.factory/context.md` renders host-specific skill invocation instead of assuming `/factory-run` everywhere.

## npm script compatibility

`init` can add these aliases to `package.json` when present:

```json
{
  "factory:worktree": "software-factory worktree create",
  "factory:worktree:clean": "software-factory worktree clean",
  "factory:worktree:pr": "software-factory worktree create-pr",
  "factory:worktree:pr:clean": "software-factory worktree clean-pr"
}
```

This preserves familiar command shapes while centralizing implementation in the package.

The merge is conservative:

- if the aliases are already correct, `package.json` is left byte-for-byte unchanged;
- if one of these names already has a different value — including a legacy command such as `bash scripts/factory/worktree.sh` — sync reports a conflict and does not overwrite it, even with `--force`;
- migrate legacy/custom scripts manually, then rerun sync;
- when only missing aliases need to be added, `package.json` is serialized as JSON. Review that diff because unrelated formatting may be normalized in the file.

## Common migration pitfalls

- **Hooks do not run**: check the selected host hook file and `software-factory doctor`; beta hosts may also require workspace trust or host-specific enablement.
- **Runtime behaves as CommonJS**: `.factory/runtime/package.json` should contain `{ "type": "module" }`; run sync.
- **PR setup did not install dependencies**: this is the safe default. Configure `prSetup` only intentionally.
- **A skill was locally customized**: move project-specific knowledge into `AGENTS.md` or configured project docs rather than editing managed skill files.
- **sync reports user modification**: either keep the file as unmanaged custom content outside managed paths or intentionally run `sync --force` after review.

For operating procedures after migration, see [manual-operator.md](manual-operator.md), [host-setup.md](host-setup.md), [upgrading.md](upgrading.md), and [troubleshooting.md](troubleshooting.md).
