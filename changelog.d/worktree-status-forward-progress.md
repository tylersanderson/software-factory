---
section: Fixed
---

`sfactory worktree status` no longer warns `HEAD has moved since factory preparation completed` for ordinary forward progress. Status now uses the same ancestry check as worktree reuse, so the warning only appears when the recorded preparation OID is not an ancestor of current HEAD — indicating a possible reset, amend, or rebase — while fast-forward commits report cleanly and existing `ahead`/`behind` information is unchanged.
