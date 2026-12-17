# Programmatic API

The root package export is intentionally small, but it is **pre-1.0 and unstable**. The CLI is the primary supported integration surface. Programmatic consumers should pin exact versions, review the changelog before upgrading, and expect breaking signature or behavior changes between minor versions.

```ts
import { validateConfig } from "@tylersanderson/software-factory";
```

Only imports from the package root are part of this surface. Deep imports into `dist/` internals are private.

## Configuration

Exports:

- `DEFAULT_CONFIG` — default schema v3 configuration after normalization;
- `validateConfig(input)` — validate unknown input and return a normalized `FactoryConfig`;
- `loadConfig(projectRoot)` — load and validate `.factory/config.json` from a project root;
- configuration types including `FactoryConfig`, `AgentsConfig`, `ProviderConfig`, `LayoutConfig`, `PortsConfig`, `CopyFileConfig`, `SetupCommandConfig`, and `AgentTarget`.

Example:

```ts
import { validateConfig } from "@tylersanderson/software-factory";

const config = validateConfig({
  schemaVersion: 3,
  verifyCommand: "npm run verify",
});
```

Invalid input throws an error. Treat the returned object as read-only policy input; do not mutate it and assume dependent defaults will be recomputed.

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
- associated result and option types.

These functions perform real filesystem and git mutations. They resolve repository layout, invoke `git` and sometimes `gh`, acquire factory mutation locks, and may run configured copy/setup commands. Do not invoke them inside attacker-controlled checkouts or with attacker-controlled configuration without the same trust analysis documented in [security.md](security.md).

PR-specific exception options such as `allowUntrusted` and `allowControlPlaneChanges` mirror the CLI's explicit operator-intent gates. They do not make untrusted code safe.

## Naming and ports

Exports:

- `slugify`, `branchTypeFromLabels`, `issueBranchName`, `issueWorktreeName`, `prWorktreeName`, `renderWorktreeName`;
- `resolveFactoryPort`.

These helpers are deterministic and are primarily useful for adapters that need to mirror factory naming or port behavior.

## Agent adapters

Exports:

- `AGENT_ADAPTERS`;
- `AgentAdapter` type.

Adapter metadata describes skill roots, hook support, session-context support, invocation rendering, and beta status. Non-Devin host adapters remain beta until validated in live host versions. Hook wire formats and payload normalization details are implementation details unless separately documented.

## Managed installation lifecycle

Exports:

- `syncProject(projectRoot, options?)`;
- `uninstallProject(projectRoot, options?)`;
- `recoverProject(projectRoot, options?)`;
- associated `SyncOptions`, `SyncResult`, `UninstallOptions`, and `RecoveryResult` types.

Example dry-run inspection:

```ts
import { syncProject } from "@tylersanderson/software-factory";

const plan = syncProject(process.cwd(), { dryRun: true });
console.log(plan.actions, plan.conflicts);
```

These functions may write managed files, edit merged host hook files, write backups, manipulate operation journals, and change project state unless run in dry-run/check modes. Prefer the CLI for normal operation. Programmatic callers are responsible for presenting destructive or force options clearly to their users.

## Versioning expectations

Breaking surfaces while pre-1.0 include exported names, argument shapes, result shapes, error behavior, generated files, CLI output contracts, configuration semantics, and hook behavior. Pin exact versions and validate upgrades in an isolated fixture before production use.
