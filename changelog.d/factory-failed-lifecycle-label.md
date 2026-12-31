---
section: Added
---

`factory:failed` lifecycle label separating automated workflow failure from human-decision escalation. `FACTORY_LIFECYCLE_LABELS`, `sfactory labels create|check|sync`, `issue transition --to factory:failed`, `issue list --state factory:failed`, strict `issue inspect` eligibility (`implementationAllowed: false`), the strict-mode shell guard, and `risk.label` collision validation all treat it like the existing lifecycle labels. `issue mark-ready` fails closed with `ISSUE_LIFECYCLE_REFUSED` on a failed issue; transition it back to `factory:draft` first. Generated project context and the `factory-run`, `factory-ci-repair`, and `factory-conflict-repair` skills route repair-budget exhaustion and unfixed verification failures to `factory:failed`, reserving `factory:needs-human` for human decisions. Migration: run `sfactory labels sync` and `sfactory sync` after upgrading.
