# Migration guide

This guide migrates an existing repository to Software Factory or replaces a previously hand-copied factory implementation. Compatibility and deprecation rules are centralized in [compatibility.md](compatibility.md).

## Current configuration model

`.factory/config.json` requires exactly `"schemaVersion": 1`. Unknown or obsolete fields hard-fail rather than being silently interpreted. The `$schema` reference points to `.factory/config.schema.json`, a synced copy of the packaged schema that always matches the installed version.

There is no automatic config migration: if you are adopting Software Factory into a repository that has hand-written factory configuration or scripts, compare your existing fields manually with [configuration.md](configuration.md), write a minimal config with `"schemaVersion": 1`, and run `sfactory sync --check` before syncing.

## Review evidence schema v2

Review evidence introduced explicit `reviewKind` support in schema v2. Existing schema v1 `.factory/reviews/` records remain readable with their original meaning: exact-head/exact-merge-base feature-review workflow evidence. Do not rewrite or copy them by hand. New records are written as schema v2; feature records make the kind explicit, and integration records additionally pin the exact first parent, incorporated upstream commit, terminal feature-reviewed head, and terminal feature fixed point.

No automatic migration is required. If an integration merge makes old feature evidence insufficient for the new head, run the `factory-review` integration checklist and record new integration evidence through `sfactory pr record-review --kind integration` with the exact commit tuple. If the prior feature chain is absent or upstream changes affect feature semantics, perform and record a full feature re-review instead; exact feature evidence for the merge head supersedes integration evidence. Approval artifacts are unaffected, remain exact head/base bound, and must never be copied into or reused as review evidence.

## `factory:failed` lifecycle label

The lifecycle gains a sixth managed label, `factory:failed`, for automated workflow failure (exhausted repair budget or unfixed verification failure), while `factory:needs-human` is reserved for human-decision escalations. A failed issue must be transitioned back to `factory:draft` before `issue mark-ready` can approve a revised specification.

After upgrading, run `sfactory labels sync` to create/update the managed label on the repository, then `sfactory sync` to regenerate managed skills, hooks, and the operating contract. Existing issue lifecycle state is unaffected; automation that escalated repair exhaustion to `factory:needs-human` should now use `factory:failed` for workflow failures and keep `factory:needs-human` for human decisions.

## Fresh migration

1. Install the package as an exact-version dev dependency in Node projects:

   ```bash
   npm install --save-dev --save-exact sfactory@0.3.0
   ```

   For non-Node projects, use an exact-version global installation or `npx` exact-version invocation.

2. Initialize:

   ```bash
   npx --yes sfactory@0.3.0 init --yes --verify-command "npm run verify"
   ```

3. Review `.factory/config.json`. In particular configure:

   - `agents.targets` (`devin`, beta host adapters, `manual`, or none/core-only);
   - `verifyCommand` (required by doctor; use the real project command, not a placeholder);
   - project documents;
   - high-risk paths;
   - safe copy/setup behavior;
   - PR setup trust policy;
   - exact `security.readyApprovers` logins when readiness approval/binding-author provenance should be enforced (empty keeps actor allowlisting optional while lifecycle state and binding integrity remain strict);
   - Docker/Podman/custom isolation before dynamic PR verification.

4. Run:

   ```bash
   sfactory sync
   sfactory doctor
   sfactory labels create
   ```

5. Review and commit all generated files together with the package/config changes.

6. Validate the actual lifecycle with a small issue: create it with `--label factory:draft`, invoke `factory-spec`, confirm the specification, run interactive `sfactory issue mark-ready <issue>`, and invoke `factory-run` only after the issue is actually labeled `factory:ready` and `issue inspect` reports a matched specification digest binding.

7. Add `sfactory sync --check` to CI if you want managed-drift detection.

## Replacing a hand-copied implementation

If a repository already has local scripts such as `scripts/factory/worktree.sh`, local guard/session hook files, or hand-copied factory skills:

1. inventory project-specific behavior before deleting anything;
2. move dependency/update gotchas into the configured maintenance notes file;
3. move framework/test/architecture rules into project docs listed in `projectDocs`;
4. configure equivalent copy/setup behavior in `.factory/config.json`;
5. run `sfactory sync`;
6. update hook references to the mode-appropriate entrypoint (`.factory/runtime/hooks/` in vendored mode, `.factory/hook.mjs` in linked mode) through the generated host hook configuration (`.devin/hooks.v1.json`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.windsurf/hooks.json`, or `.gemini/settings.json`); entries matching the current generated shape or a manifest-recorded fingerprint are reconciled by sync, while unrecognized factory-looking entries require human review;
7. preserve existing npm script names as aliases if contributors know them;
8. compare generated skills with local copies and move only project-specific additions into project-owned docs;
9. remove legacy copies only after the package-backed worktree, hook, and verification flows pass;
10. open the migration as a PR and let a human merge it.

## Setup-command security behavior

Prefer structured executable/argv setup entries:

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

`args` is not valid with `shellCommand`. Consider adding `timeoutSeconds` and an explicit minimal `passEnv` list. Setup commands do not receive the full ambient environment. Treat dependency installation in PR worktrees as untrusted-code execution; `prSetup` therefore defaults to `never`, which is an absolute no-setup policy even when an approval artifact exists. If setup is enabled intentionally, isolated PR execution mode runs it through the configured isolation provider.

## PR checkout and control-plane policy

`worktree.prCheckout` defaults to `trusted-authors`. `trustedPrAuthors` controls checkout eligibility as well as setup eligibility. PRs that modify agent/control-plane files — including dependency/build control files — require explicit human review. Exceptions are authorized only through a local approval artifact written by interactive `sfactory pr approve <pr>` after reviewing `sfactory pr inspect <pr>` and recording the prerequisite escalation with `sfactory pr request-approval <pr>`; artifacts bind exact head/base commits and are local operator records, not portable cryptographic proof. There are no command-line bypass flags. Agents must never create, modify, or delete approval artifacts.

Dynamic dependency/build/test/verification commands in PR worktrees use `sfactory pr verify` or `sfactory pr exec` and require configured isolation by default. `isolation.provider: "none"` fails closed. Configure a trusted image for Docker/Podman or an external custom runner; treat `security.prExecutionMode: "host"` as unsafe compatibility posture rather than a migration convenience.

A relative or checkout-controlled `core.hooksPath` (including tracked `.githooks`) causes PR worktree creation to fail closed. Keep tracked hooks for trusted issue workflows if desired, but move hooks outside repository-controlled content or remove the setting before using PR worktrees. Factory-controlled PR checkout also forces a temporary empty hooks path and uses a detached HEAD.

## Init copy/setup behavior

`init --yes` does not silently accept detected `.env.example` copying or dependency setup. Add positive `--copy-config` and/or `--setup-commands` flags only after deciding those behaviors are safe for the project.

## npm script compatibility

When `sfactory` is a declared local dependency, `init` can add this alias to `package.json`:

```json
{
  "factory": "sfactory"
}
```

so every factory command is available as `npm run factory -- <args>` (or `pnpm factory`, `yarn factory`, `bun run factory`). This centralizes implementation in the package while keeping invocation familiar for contributors. In vendored/npx-only projects without a declared local dependency, the bare alias is not added; an exact factory-owned `"factory": "sfactory"` alias from an older installation is removed by package-script repair because it cannot be resolved portably. Projects without a local dependency use the exact-version `npx --yes sfactory@<version>` prefix rendered in the operating contract. An sfactory source checkout is the one exception: because npm treats the same-name/same-version checkout as the requested package without linking its bin, the contract uses the repository-root-relative, locally built `node dist/cli.js` prefix instead.

The merge is conservative:

- if the alias is already correct in a local-dependency project, `package.json` is left byte-for-byte unchanged;
- if `factory` already has a different value in a local-dependency project — including a legacy command such as `bash scripts/factory/worktree.sh` — sync reports a conflict and does not overwrite it, even with `--force`;
- customized `factory` scripts in no-local-dependency projects are preserved and reported as conflicts, but they are not treated as the canonical invocation;
- migrate legacy/custom scripts manually when they should become the canonical local-dependency alias, then rerun sync;
- when missing aliases need to be added or a factory-owned bare alias needs to be removed, `package.json` is serialized as JSON. Review that diff because unrelated formatting may be normalized in the file.

## Common migration pitfalls

- **Hooks do not run**: check the selected host hook file and `sfactory doctor`; beta hosts may also require workspace trust or host-specific enablement.
- **Runtime behaves as CommonJS**: `.factory/runtime/package.json` should contain `"type": "module"`; run sync.
- **PR setup did not install dependencies**: this is the safe default. Configure `prSetup` only intentionally.
- **A skill was locally customized**: move project-specific knowledge into `AGENTS.md` or configured project docs rather than editing managed skill files.
- **sync reports user modification**: either keep the file as unmanaged custom content outside managed paths or intentionally run `sync --force` after review.
- **config is rejected after upgrade**: check that `schemaVersion` is exactly `1`, remove obsolete fields, and compare the current reference — obsolete fields are never migrated silently.

For operating procedures after migration, see [manual-operator.md](manual-operator.md), [host-setup.md](host-setup.md), [upgrading.md](upgrading.md), and [troubleshooting.md](troubleshooting.md).
