---
section: Added
---

`sfactory issue spec-check <issue-number> [--json]` is a read-only advisory lint of the specification contract: required sections, the 12,000-character body budget, the 7-criterion budget, and valid `factory-acceptance-criteria`/`factory-retrieval-hints` blocks, enforced by a deterministic retrieval-hints contract validator sharing the acceptance-criteria fenced-block recognition. `sfactory issue mark-ready` now prints those findings plus the issue URL before confirmation, displays the complete specification through `$PAGER` or bounded evidence at the specification budget, accepts multiple issue numbers for sequential per-issue review, and supports `--edit` to revise the body in `$VISUAL`/`$EDITOR` before binding; the digest covers only the final post-edit text after the existing re-fetch consistency checks. Findings never mutate issue state or change `implementationAllowed`.
