import type { PrCleanupGuidance } from "../core/pr-cleanup-guidance.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";

export function printPrCleanupGuidanceHuman(guidance: PrCleanupGuidance): void {
  process.stdout.write(
    "  Cleanup guidance: PR is merged; operator must run this read-only dry-run command:\n" +
      `    ${guidance.command}\n` +
      `  Issue worktree: #${guidance.issue} ${sanitizeProcessOutput(guidance.worktreePath, 500)}\n` +
      `  Would delete branch (dry-run preview): ${sanitizeProcessOutput(guidance.wouldDeleteBranch, 300)}\n`,
  );
}
