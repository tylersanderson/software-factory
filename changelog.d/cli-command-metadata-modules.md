---
section: Changed
---

CLI command help text, accepted flags, subcommand tables, and machine-JSON error routing now live in per-command metadata modules under `src/cli/commands/` behind a typed `CommandMetadata` interface, so the central CLI dispatcher consumes a single registry instead of duplicating per-command tables. Public help text, usage errors, exit statuses, and JSON envelopes are unchanged.
