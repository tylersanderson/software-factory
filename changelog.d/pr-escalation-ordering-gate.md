---
section: Breaking
---

`sfactory pr approve <pr>` now enforces a prerequisite escalation ordering gate: it refuses with `PR_APPROVAL_REQUIRED` unless `sfactory pr request-approval <pr>` first wrote a digest-verified record under `.factory/escalations/` matching the exact repository, PR number, and head/base commits and covering every selected exception kind. Escalation records expire 24 hours after their recorded request time and are invalidated by any head/base movement.
