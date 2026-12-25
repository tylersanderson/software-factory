import { loadConfig } from "../core/config.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { parsePositiveInteger } from "../core/number.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import {
  mergeReadinessGuidance,
  PR_MERGE_READINESS_EVIDENCE_DOMAIN_NOTE,
} from "../core/pr-merge-readiness-guidance.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";
import {
  loadPrMergeReadiness,
  type PrMergeReadinessAssessment,
} from "../core/pr-merge-readiness.js";

export function prMergeReadinessJsonEnvelope(assessment: PrMergeReadinessAssessment) {
  const { number, ...rest } = assessment;
  return {
    schemaVersion: 1,
    type: `${JSON_TYPE_PREFIX}.pr-merge-readiness`,
    pr: number,
    ...rest,
  };
}

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export function formatPrMergeReadinessHuman(assessment: PrMergeReadinessAssessment): string {
  let output =
    `PR #${assessment.number} merge readiness: ${assessment.status}\n` +
    `  Head: ${assessment.headSha}\n` +
    `  Base: ${assessment.baseSha}\n` +
    "  This is not a merge instruction, merge approval, or proof that merging is safe.\n" +
    `  Evidence domains: ${PR_MERGE_READINESS_EVIDENCE_DOMAIN_NOTE}\n`;
  if (assessment.reasons.length === 0) {
    return `${output}  Reasons: no factory-visible blockers\n`;
  }
  const groups = [
    { impact: "blocker", heading: "Blockers" },
    { impact: "indeterminate", heading: "Incomplete or indeterminate evidence" },
    { impact: "warning", heading: "Warnings" },
  ] as const;
  for (const group of groups) {
    const items = assessment.reasons.filter((item) => item.impact === group.impact);
    if (items.length === 0) continue;
    output += `  ${group.heading} (${items.length}):\n`;
    for (const item of items) {
      const guidance = item.guidance ?? mergeReadinessGuidance(item.code);
      output +=
        `  - [${item.impact}] ${item.code}: ${sanitizeProcessOutput(item.message, 500)}\n` +
        `    Guidance [${guidance.kind}]: ${guidance.summary}\n` +
        `    Next action: ${guidance.nextAction}\n`;
    }
  }
  return output;
}

function printHuman(assessment: PrMergeReadinessAssessment): void {
  process.stdout.write(formatPrMergeReadinessHuman(assessment));
}

export function mergeReadinessPrCli(cwd: string, input: string, json: boolean): void {
  const prNumber = parsePositiveInteger(input, "PR number");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const assessment = loadPrMergeReadiness(primaryRoot, prNumber, config);
  const payload = prMergeReadinessJsonEnvelope(assessment);
  if (json) printJson(payload);
  else printHuman(assessment);
  if (assessment.status !== "ready") process.exitCode = 1;
}
