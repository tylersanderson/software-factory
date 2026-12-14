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
  const next =
    result.kind === "pr" ? `/factory-triage ${result.number}` : `/factory-run ${result.number}`;
  const cleanup =
    result.kind === "pr"
      ? `software-factory worktree clean-pr ${result.number}`
      : `software-factory worktree clean ${result.number}`;
  process.stdout.write(
    `\n${heading}${suffix}:\n` +
      `  Path:     ${result.path}\n` +
      `  Branch:   ${result.branch ?? "unknown"}\n` +
      `  Port:     ${result.port} (use E2E_PORT=${result.port} when applicable)\n` +
      `  Setup:    ${result.setup?.status ?? "skipped"}${result.setup?.reason ? ` (${result.setup.reason})` : ""}\n\n` +
      `Open '${result.path}' in an agent session (or use it as workdir) and run: ${next}\n` +
      `Cleanup after merge/close: ${cleanup}\n`,
  );
}
