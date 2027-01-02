---
section: Added
---

`sfactory workflow run --intentional-failure` marks every audit entry in the run as an intentional red-team/validation failure so `audit report` separates intentional failures from accidental failures in the headline versus clean end-to-end rates. The `sfactory.workflow-run` JSON envelope and `WorkflowRunResult` now report `intentionalFailure`, and `RunWorkflowOptions` accepts `intentionalFailure`.
