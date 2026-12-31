---
section: Added
---

`sfactory pr request-approval <pr-number> [--json]` (JSON type `sfactory.pr-escalation-record`) writes owner-only, digest-verified escalation records under gitignored `.factory/escalations/` bound to the exact `(repository, prNumber, headRefOid, baseRefOid, requiredExceptions)` with symlink refusal. `sfactory pr inspect` remains read-only and reports `approval.escalation` status, `sfactory doctor` adds an escalation record hygiene check, and managed `.factory/.gitignore` now covers `escalations/`.
