---
section: Added
---

`sfactory pr escalations list [--json]` (JSON type `sfactory.pr-escalation-list`) lists local escalation records under `.factory/escalations/` with PR number, exception kinds, bound head/base commits, request time, and expiry status, mirroring `pr approvals list` output conventions. Listing refuses symlinked containment and reports malformed or symlinked entries as malformed rows instead of crashing.
