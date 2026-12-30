---
section: Fixed
---

`sfactory init` no longer auto-selects `scripts/verify` or `scripts/verify.sh` as the verification command unless the file is plausibly executable in the platform shell: POSIX candidates require an execute bit, and extensionless or `.sh` scripts are never auto-selected on Windows where cmd.exe cannot invoke them directly. Previously init wrote a `verifyCommand` that failed at runtime with permission denied or an unrecognized command; unusable scripts now leave `verifyCommand` empty with the existing action-required guidance, and explicit `--verify-command` behavior is unchanged.
