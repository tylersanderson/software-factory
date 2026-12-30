---
section: Fixed
---

doctor diagnostics are more accurate and actionable (pre-1.0 diagnostic-contract correction; some detail strings changed): a missing `gh` now reports `gh executable unavailable on PATH` with remediation, manifest-only hash drift is reported as managed manifest metadata/hash drift rather than stale or missing generated files, every actionable `warn`/`fail` check carries remediation, and well-known non-secret agent connector variables (`SSH_AUTH_SOCK`, `DBUS_SESSION_BUS_ADDRESS`) are reported as a separate informational check instead of the secret-like ambient environment warning. Secret-like names such as `NODE_AUTH_TOKEN` still warn and execution filtering is unchanged. `init` human output and `init --json` `readinessGaps` now preserve doctor `remediation` when present.
