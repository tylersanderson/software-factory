import type { WorktreeResult } from "../core/worktree.js";

export function printWorktreeResult(result: WorktreeResult, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (result.status === "removed") {
    process.stdout.write(`Removed ${result.kind === "pr" ? "PR " : ""}worktree: ${result.path}\n`);
    return;
  }
  const heading = result.kind === "pr" ? "PR worktree ready" : "Worktree ready";
  const suffix = result.status === "reused" ? " (reused existing)" : "";
  process.stdout.write(
    `\n${heading}${suffix}:\n` +
      `  Path:     ${result.path}\n` +
      `  Branch:   ${result.branch ?? (result.kind === "pr" ? "detached HEAD" : "unknown")}\n` +
      `  Port:     ${result.port} (use E2E_PORT=${result.port} when applicable)\n` +
      `  Setup:    ${result.setup?.status ?? "skipped"}${result.setup?.reason ? ` (${result.setup.reason})` : ""}\n\n` +
      `Use '${result.path}' only as a workdir from your current trusted session; do not open it as a new agent project root without first reviewing agent hooks, rules, and instruction files.\n` +
      `Run: ${result.nextSkillCommand}\n` +
      `Cleanup after merge/close: ${result.cleanupCommand}\n`,
  );
}
