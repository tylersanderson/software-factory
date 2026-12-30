import type {
  PruneWorktreesResult,
  RepairWorktreeResult,
  WorktreeListResult,
  WorktreeResult,
  WorktreeStatusResult,
} from "../core/worktree.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";

export function printWorktreeResult(result: WorktreeResult, json: boolean): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.worktree-result`, ...result }, null, 2)}\n`,
    );
    return;
  }
  if (result.status === "removed" || result.status === "missing" || result.status === "planned") {
    if (result.status === "planned") {
      process.stdout.write(
        `Dry run: would clean ${result.kind === "pr" ? "PR " : ""}worktree: ${result.path}\n${(result.plannedActions ?? []).map((action) => `- ${action}\n`).join("")}`,
      );
      return;
    }
    process.stdout.write(
      result.status === "missing"
        ? `No ${result.kind === "pr" ? "PR " : ""}worktree existed: ${result.path}\n`
        : `Removed ${result.kind === "pr" ? "PR " : ""}worktree: ${result.path}\n`,
    );
    return;
  }
  if (result.status !== "created" && result.status !== "reused") {
    // Deliberate programmer invariant: WorktreeResult status is a closed union already
    // handled above, so this is unreachable unless the type contract is violated.
    throw new Error("unsupported worktree result status");
  }
  const heading = result.kind === "pr" ? "PR worktree ready" : "Worktree ready";
  const suffix = result.status === "reused" ? " (reused existing)" : "";
  process.stdout.write(
    `\n${heading}${suffix}:\n` +
      `  Path:     ${result.path}\n` +
      `  Branch:   ${result.branch ?? (result.kind === "pr" ? "detached HEAD" : "unknown")}\n` +
      `  Port:     ${result.port}\n` +
      `  Setup:    ${result.setup?.status ?? "skipped"}${result.setup?.reason ? ` (${result.setup.reason})` : ""}\n\n` +
      `Use '${result.path}' only as a workdir from your current trusted session; do not open it as a new agent project root without first reviewing agent hooks, rules, and instruction files.\n` +
      `Next: ${result.nextAction.instruction}\n` +
      `Cleanup after merge/close: ${result.cleanupCommand}\n` +
      (result.warnings.length > 0
        ? `Warnings:\n${result.warnings.map((warning) => `- ${warning}`).join("\n")}\n`
        : ""),
  );
}

export function printWorktreeStatus(result: WorktreeStatusResult, json: boolean): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.worktree-status`, ...result }, null, 2)}\n`,
    );
    return;
  }
  process.stdout.write(
    `Worktree status: ${result.path}\n` +
      `  Exists: ${result.exists ? "yes" : "no"}\n` +
      `  Registered: ${result.registered ? "yes" : "no"}\n` +
      `  Branch: ${result.branch ?? (result.kind === "pr" ? "detached HEAD" : "unknown")}\n` +
      `  Dirty: ${result.dirty ? "yes" : "no"}\n` +
      `  Locked: ${result.locked ? "yes" : "no"}\n` +
      `  Preparation: ${result.copyComplete === undefined ? "unrecorded" : result.copyComplete && result.setupComplete ? "complete" : "incomplete"}\n` +
      (result.ahead !== undefined && result.behind !== undefined
        ? `  Branch drift: ${result.ahead} ahead, ${result.behind} behind base\n`
        : "") +
      (result.issues.length > 0
        ? `Issues:\n${result.issues.map((issue) => `- ${issue}`).join("\n")}\n`
        : "Issues: none\n") +
      (result.warnings.length > 0
        ? `Warnings:\n${result.warnings.map((warning) => `- ${warning}`).join("\n")}\n`
        : "") +
      (result.diagnostics.some((d) => d.remediation)
        ? `Suggested next steps (run only after reviewing; nothing is changed automatically):\n${result.diagnostics
            .filter((d) => d.remediation)
            .map((d) => `- [${d.code}] ${d.remediation}`)
            .join("\n")}\n`
        : ""),
  );
}

export function printWorktreeRepair(result: RepairWorktreeResult, json: boolean): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.worktree-repair`, ...result }, null, 2)}\n`,
    );
    return;
  }
  process.stdout.write(
    result.status === "unchanged"
      ? `No repair was needed: ${result.path}\n`
      : `Repaired worktree state: ${result.path}\n${result.actions.map((action) => `- ${action}\n`).join("")}`,
  );
  if (result.warnings.length > 0) {
    process.stdout.write(
      `Warnings:\n${result.warnings.map((warning) => `- ${warning}`).join("\n")}\n`,
    );
  }
}

export function printWorktreePrune(result: PruneWorktreesResult, json: boolean): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.worktree-prune`, ...result }, null, 2)}\n`,
    );
    return;
  }
  process.stdout.write(
    result.status === "unchanged"
      ? "No stale factory worktree metadata found.\n"
      : `Pruned factory worktree metadata:\n${result.actions.map((action) => `- ${action}\n`).join("")}`,
  );
}

export function printWorktreeList(result: WorktreeListResult, json: boolean): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.worktree-list`, ...result }, null, 2)}\n`,
    );
    return;
  }
  if (result.worktrees.length === 0) {
    process.stdout.write("No factory worktrees are registered for this repository.\n");
    return;
  }
  for (const entry of result.worktrees) {
    const flags = [
      entry.exists ? "" : "missing-dir",
      entry.dirty ? "dirty" : "",
      entry.locked ? "locked" : "",
      entry.prunable ? "prunable" : "",
      entry.preparation === "complete" ? "" : `preparation-${entry.preparation}`,
    ].filter(Boolean);
    process.stdout.write(
      `${entry.kind === "pr" ? "pr" : "issue"} #${entry.number}  ${entry.branch ?? "detached"}  port ${entry.port}  ${entry.path}${flags.length > 0 ? `  [${flags.join(", ")}]` : ""}\n`,
    );
  }
}
