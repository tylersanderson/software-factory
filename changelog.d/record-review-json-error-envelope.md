---
section: Fixed
---

`sfactory pr record-review --json` now writes fatal usage and validation errors to stderr as a single `sfactory.error` JSON envelope with empty stdout, matching the documented `--json` error contract. Successful output remains the `sfactory.pr-review-evidence-record` envelope and the non-JSON human error format is unchanged.
