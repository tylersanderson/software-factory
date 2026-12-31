---
section: Migration required
---

Update operator runbooks and automation that invoke `sfactory pr approve` to run `sfactory pr request-approval <pr>` first after reviewing the exact head/base commits; no configuration change is required and existing approval artifacts remain valid, but approval now fails closed without a matching fresh escalation record.
