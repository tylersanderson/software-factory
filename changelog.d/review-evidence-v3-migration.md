---
section: Migration required
---

upgrade cooperating factory installations/automation together after schema v3 review evidence is first written. New binaries continue to read schema v1/v2 records without synthesizing severity counts, but older binaries fail closed on schema v3 records and report review evidence as missing or malformed until upgraded. Update `pr record-review` automation to pass all four severity flags whenever the recorded finding total is non-zero.
