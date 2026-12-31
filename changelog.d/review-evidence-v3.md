---
section: Added
---

schema v3 independent-review evidence binds digest-covered `severityCounts` (`critical`, `high`, `medium`, `low`) without storing finding prose or diff content. `sfactory pr inspect` and `sfactory pr merge-readiness` expose additive severity summary fields (`severitySummary` on inspection, `severityCounts`/`blockingFindings` in readiness review evidence), and `pr merge-readiness` emits the new `review-blocking-findings` blocker whenever fresh schema v3 evidence records unresolved `critical` or `high` findings; `medium`/`low`-only findings do not block. The merge-readiness envelope schema, golden fixtures, `factory-review` skill, and documentation are updated in lockstep.
