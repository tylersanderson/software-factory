---
section: Fixed
---

the `npm run verify` gate and pull-request CI now run the read-only `node dist/cli.js sync --check` managed-output synchronization check after the build, closing the gap that allowed stale managed output and manifest metadata to merge with green CI. A new `npm run sync:check` script exposes the check, factory-run/factory-conflict-repair workflow prompts and contributor/ownership documentation instruct regenerating managed output with `npm run factory:sync` before committing, and regression coverage asserts the check reports drift for every canonical managed skill copy and stale manifest hashes without writing files.
