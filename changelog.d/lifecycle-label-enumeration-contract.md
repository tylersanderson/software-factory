---
section: Internal
---

lifecycle-label enumeration contract test (`test/unit/lifecycle-labels-contract.test.ts`) keeps every hand-maintained `factory:*` label list synchronized with `FACTORY_LIFECYCLE_LABELS`: the `labels.ts` lifecycle definitions, both JSON schema enums, generated-context source, documentation prose enumerations, and integration-test fixtures. The exec-guard label pattern is now derived from the constant, and the deliberate `READY_APPROVAL_OR_RENEWAL_STATES`, `ACTIVE_LABELS`, and `issue transition` help subsets are documented as intentional exclusions. Adding or removing a lifecycle label now fails `npm run verify` with a pointer to each site that must be updated.
