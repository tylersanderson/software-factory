# Managed and project-owned files

The ownership boundary determines what may be edited directly and what `sync` manages.

| Path or state                                                                                                                               | Owner                                | Edit directly?   | Sync/uninstall behavior                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------- |
| `.factory/config.json`                                                                                                                      | Project                              | Yes              | Read by sync; preserved by uninstall unless `--include-config`                                        |
| `.factory/config.schema.json`                                                                                                               | Factory managed (vendored only)      | No               | Synced local JSON schema copy; absent in linked mode, where `$schema` resolves inside `node_modules`  |
| `.factory/context.md`                                                                                                                       | Factory managed (vendored only)      | No               | Regenerated; modified content conflicts; absent in linked mode, where `sfactory context` renders live |
| `.factory/manifest.json`                                                                                                                    | Factory managed                      | No               | Ownership/hashes for managed files plus generated hook-entry fingerprints                             |
| `.factory/.gitignore`                                                                                                                       | Factory managed                      | No               | Regenerated; ignores local factory state                                                              |
| `.factory/runtime/**`                                                                                                                       | Factory managed (vendored only)      | No               | Copied compiled runtime; exact managed tree; absent in linked mode                                    |
| `.factory/hook.mjs`                                                                                                                         | Factory managed (linked only)        | No               | Static version-agnostic shim delegating to the `sfactory/hook` package export                         |
| `.agents/skills/factory-*/**`                                                                                                               | Factory managed for selected targets | No               | Exact managed skill directories (full prompts in vendored mode, thin delegating stubs in linked mode) |
| `.claude/skills/factory-*/**`, `.windsurf/skills/factory-*/**`, `.gemini/skills/factory-*/**`                                               | Factory managed for selected targets | No               | Installed/removed according to `agents.targets`                                                       |
| `.windsurf/workflows/factory-*.md` and `.gemini/commands/factory-*.toml`                                                                    | Factory managed                      | No               | Generated wrappers                                                                                    |
| `.devin/hooks.v1.json`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.windsurf/hooks.json`, `.gemini/settings.json` | Project-owned merged files           | Yes, carefully   | Factory entries are merged/preserved; unrelated entries are preserved                                 |
| `AGENTS.md` factory block                                                                                                                   | Factory managed block                | No               | Only `BEGIN/END sfactory` block is replaced                                                           |
| `AGENTS.md` outside factory block                                                                                                           | Project                              | Yes              | Preserved                                                                                             |
| `package.json` and its scripts                                                                                                              | Project                              | Yes              | Optional conservative alias merge; custom conflicts are not overwritten                               |
| `.github` issue/PR templates                                                                                                                | Project after installation           | Yes              | Optional templates; uninstall does not infer ownership beyond manifest records                        |
| `.factory/approvals`, `.factory/locks`, `operation-journal.json`, `worktree-state`, `backups`                                               | Local operational state              | Usually no       | Ignored; inspect during approval review, recovery, or cleanup                                         |
| sibling `*-wt-*` worktrees                                                                                                                  | Factory-created working directories  | Work inside them | Managed by worktree commands, not sync                                                                |

## Practical rules

1. Change `.factory/config.json`, then run `sfactory sync`; do not edit generated output to make persistent changes.
2. Use `sfactory sync --check` in CI to detect drift.
3. Use `--force` only after reviewing modified managed content. Backups are written before forced replacement.
4. Do not run `sync` after uninstall unless reinstalling; it will recreate managed state from the preserved config.
5. Merged host hook files can remain as structurally empty files after uninstall because the implementation cannot always prove they did not exist before installation.

See [architecture.md](architecture.md) for implementation details.
