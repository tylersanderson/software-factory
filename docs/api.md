# Programmatic API

The root package export is a narrow CLI-support surface for consumers that need to drive the same lifecycle operations exposed by the `software-factory` CLI. It is **pre-1.0 and experimental**. The CLI and its documented machine-readable JSON contracts are the primary integration surface.

```ts
import { validateConfig } from "@tylersanderson/software-factory";
```

Only imports from the package root are part of this surface. Deep imports into `dist/` internals are private and may change in any release.

## Stability tiers

1. **Primary:** the CLI commands, documented machine-readable JSON envelopes, structured error codes, and generated project behavior.
2. **Experimental:** the root programmatic exports documented here. Pin exact versions, review the changelog before upgrading, and expect breaking signature or behavior changes between pre-1.0 minor versions.
3. **Private:** deep imports, generated hook implementation details, host payload normalization, file layout inside `dist/`, and undocumented helper functions.

## Configuration

Exports:

- `validateConfig(input)` — validate unknown input and return a normalized `FactoryConfig`;
- `loadConfig(projectRoot)` — load and validate `.factory/config.json` from a project root;
- configuration types including `FactoryConfig`, `AgentsConfig`, `ProviderConfig`, `LayoutConfig`, `PortsConfig`, `CopyFileConfig`, `SetupCommandConfig`, and `AgentTarget`.

Example:

```ts
import { validateConfig } from "@tylersanderson/software-factory";

const config = validateConfig({
  verifyCommand: "npm run verify",
});
```

Project config has one current shape and no `schemaVersion` field. Unknown or obsolete fields are rejected. Treat the returned object as read-only policy input; do not mutate it and assume dependent defaults will be recomputed.

## Errors

Exports:

- `FactoryError` — structured error class used for stable machine-readable factory failures;
- `factoryErrorCode(error)` — extract the stable structured error code when one exists;
- `FactoryErrorCode` — union of documented structured codes.

Automation should still treat any thrown error or nonzero CLI exit as failure even when no structured code exists.

## Exec guard evaluation

Exports:

- `evaluateExecCommand(command, options?)`;
- `GuardDecision` and `GuardOptions` types.

Example:

```ts
import { evaluateExecCommand } from "@tylersanderson/software-factory";

const decision = evaluateExecCommand("gh pr merge 123", {
  workdir: process.cwd(),
});

if (!decision.allowed) console.error(decision.reason);
```

The guard is accident prevention, not a sandbox. Shell parsing can be bypassed by indirection or by a compromised agent. Do not use this API as the sole authorization mechanism for untrusted execution.

## Worktree lifecycle

Exports include:

- `createIssueWorktree(cwd, issueInput, slugInput?, prefixInput?, options?)`;
- `cleanIssueWorktree(cwd, issueInput, options?)`;
- `createPrWorktree(cwd, prInput, options?)`;
- `cleanPrWorktree(cwd, prInput, options?)`;
- `worktreeStatus(cwd, input, kind)`;
- `repairWorktree(cwd, input, kind)`;
- `pruneFactoryWorktrees(cwd)`;
- associated result and option types, including `CleanWorktreeOptions`.

These functions perform real filesystem and git mutations. They resolve repository layout, invoke `git` and sometimes `gh`, acquire factory mutation locks, and may run configured copy/setup commands. Do not invoke them inside attacker-controlled checkouts or with attacker-controlled configuration without the same trust analysis documented in [security.md](security.md).

PR-specific exception options such as `allowUntrusted` and `allowControlPlaneChanges` mirror the CLI's explicit operator-intent gates. They do not make untrusted code safe.

## Ports

`resolveFactoryPort` exposes the deterministic port calculation used by the CLI's `port` commands. Its workspace-kind input type is exported as `FactoryWorkspace`.

## Managed installation lifecycle

Exports:

- `syncProject(projectRoot, options?)`;
- `uninstallProject(projectRoot, options?)`;
- `recoverProject(projectRoot, options?)`;
- associated `SyncOptions`, `SyncResult`, `UninstallOptions`, `RecoverProjectOptions`, `RecoveryResult`, and nested `OperationJournal` types.

`SyncOptions` is limited to the public sync controls `check`, `dryRun`, `force`, and `packageScripts`. `UninstallOptions` is limited to `check`, `dryRun`, `force`, and `includeConfig`. Installer configuration injection and operation-journal recovery controls are private implementation details; the public functions reject them at runtime as well as omitting them from the exported types.

Example dry-run inspection:

```ts
import { syncProject } from "@tylersanderson/software-factory";

const plan = syncProject(process.cwd(), { dryRun: true });
console.log(plan.actions, plan.conflicts);
```

These functions may write managed files, edit merged host hook files, write backups, manipulate operation journals, and change project state unless run in dry-run/check modes. Prefer the CLI for normal operation. Programmatic callers are responsible for presenting destructive or force options clearly to their users.

## Versioning expectations

Breaking surfaces while pre-1.0 include exported names, argument shapes, result shapes, error behavior, generated files, CLI output contracts, configuration semantics, skills/prompt workflow semantics, and hook behavior. Pin exact versions and validate upgrades in an isolated fixture before production use. The canonical cross-surface rules are in [compatibility.md](compatibility.md).
