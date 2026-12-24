import { loadConfig } from "../core/config.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { parsePositiveInteger } from "../core/number.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";
import {
  loadPrMergeReadiness,
  type PrMergeReadinessAssessment,
} from "../core/pr-merge-readiness.js";

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function printHuman(assessment: PrMergeReadinessAssessment): void {
  process.stdout.write(
    `PR #${assessment.number} merge readiness: ${assessment.status}\n` +
      `  Head: ${assessment.headSha}\n` +
      `  Base: ${assessment.baseSha}\n` +
      "  This is not a merge instruction, merge approval, or proof that merging is safe.\n",
  );
  if (assessment.reasons.length === 0) {
    process.stdout.write("  Reasons: no factory-visible blockers\n");
    return;
  }
  process.stdout.write("  Reasons:\n");
  for (const item of assessment.reasons) {
    process.stdout.write(
      `  - [${item.impact}] ${item.code}: ${sanitizeProcessOutput(item.message, 500)}\n`,
    );
  }
}

export function mergeReadinessPrCli(cwd: string, input: string, json: boolean): void {
  const prNumber = parsePositiveInteger(input, "PR number");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const assessment = loadPrMergeReadiness(primaryRoot, prNumber, config);
  const { number, ...rest } = assessment;
  const payload = {
    type: `${JSON_TYPE_PREFIX}.pr-merge-readiness`,
    pr: number,
    ...rest,
  };
  if (json) printJson(payload);
  else printHuman(assessment);
  if (assessment.status !== "ready") process.exitCode = 1;
}
