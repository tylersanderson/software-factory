---
section: Breaking
---

`sfactory pr record-review` now writes review-evidence schema v3 records. When total findings are non-zero, `--critical-findings`, `--high-findings`, `--medium-findings`, and `--low-findings` are required and must sum to `--standards-findings + --spec-findings`; when the total is zero the flags default to zero and non-zero values are rejected.
