import { loadConfig } from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";
import { parsePositiveInteger } from "../core/number.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import { buildPrCleanupGuidance, type PrCleanupGuidance } from "../core/pr-cleanup-guidance.js";
import { fetchPrHeadMetadata } from "../core/pr-metadata.js";
import { compactPrWatchOutcome } from "../core/pr-machine-output.js";
import { printPrCleanupGuidanceHuman } from "./pr-cleanup-guidance-output.js";
import type { PrMachineDetail } from "./machine-detail.js";
import {
  validatePrWatchTiming,
  watchPrActionsChecks,
  type PrWatchOutcome,
} from "../core/pr-watch.js";

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function printHuman(
  prNumber: number,
  headSha: string,
  outcome: PrWatchOutcome,
  cleanupGuidance?: PrCleanupGuidance,
): void {
  const label =
    outcome.status === "completed" ? (outcome.conclusion ?? "completed") : outcome.status;
  process.stdout.write(
    `PR #${prNumber} CI watch: ${label}${outcome.timedOut ? " (timed out)" : ""} after ${outcome.elapsedSeconds}s\n` +
      `  Head: ${headSha}\n` +
      `  Checks: ${outcome.checks.length}${outcome.checksIncomplete ? " (list incomplete)" : ""}\n`,
  );
  const shown = outcome.checks.slice(0, 20);
  for (const check of shown) {
    const identity = [`run ${check.runId}`];
    if (check.jobId !== undefined) identity.push(`job ${check.jobId}`);
    process.stdout.write(
      `  - ${check.conclusion ?? check.status}: ${sanitizeProcessOutput(check.workflowName, 200)} / ${sanitizeProcessOutput(check.name, 300)} (${identity.join(", ")})\n` +
        (check.url ? `    ${sanitizeProcessOutput(check.url, 500)}\n` : ""),
    );
  }
  if (outcome.checks.length > shown.length) {
    process.stdout.write(`  … ${outcome.checks.length - shown.length} additional checks omitted\n`);
  }
  if (outcome.requiredChecks.length > 0 || outcome.requiredChecksIncomplete) {
    process.stdout.write(
      `  Required checks: ${outcome.requiredChecks.length}${outcome.requiredChecksIncomplete ? " (list incomplete)" : ""}\n`,
    );
    const shownRequired = outcome.requiredChecks.slice(0, 20);
    for (const check of shownRequired) {
      const inspectability = check.providerInspectable ? "inspectable" : "provider not inspectable";
      process.stdout.write(
        `  - required ${check.conclusion ?? check.status}: ${sanitizeProcessOutput(check.context, 300)} (${check.provider}, ${inspectability})\n` +
          (check.url ? `    ${sanitizeProcessOutput(check.url, 500)}\n` : ""),
      );
    }
    if (outcome.requiredChecks.length > shownRequired.length) {
      process.stdout.write(
        `  … ${outcome.requiredChecks.length - shownRequired.length} additional required checks omitted\n`,
      );
    }
  }
  if (cleanupGuidance) printPrCleanupGuidanceHuman(cleanupGuidance);
}

export async function watchPrCli(
  cwd: string,
  input: string,
  options: {
    json: boolean;
    timeoutSeconds?: string;
    intervalSeconds?: string;
    detail?: PrMachineDetail;
  },
): Promise<void> {
  const prNumber = parsePositiveInteger(input, "PR number");
  if (!options.json && options.detail !== undefined) {
    throw new FactoryError("CLI_USAGE", "--detail requires --json");
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const timing = validatePrWatchTiming({
    ...(options.timeoutSeconds !== undefined
      ? { timeoutSeconds: parsePositiveInteger(options.timeoutSeconds, "--timeout-seconds") }
      : {}),
    ...(options.intervalSeconds !== undefined
      ? { intervalSeconds: parsePositiveInteger(options.intervalSeconds, "--interval-seconds") }
      : {}),
  });
  const metadata = fetchPrHeadMetadata(primaryRoot, prNumber, config.provider.remote);
  const outcome = await watchPrActionsChecks(
    primaryRoot,
    config.provider.remote,
    metadata.headRefOid,
    timing,
    metadata.baseRefName,
  );
  const cleanupGuidance =
    outcome.conclusion === "success" ? buildPrCleanupGuidance(primaryRoot, metadata) : undefined;
  const detail = options.detail ?? "full";
  const payload = {
    type: `${JSON_TYPE_PREFIX}.pr-watch`,
    pr: prNumber,
    headSha: metadata.headRefOid,
    ...(detail === "compact"
      ? compactPrWatchOutcome(outcome)
      : { detail: "full" as const, ...outcome }),
    ...(cleanupGuidance ? { cleanupGuidance } : {}),
  };
  if (options.json) printJson(payload);
  else printHuman(prNumber, metadata.headRefOid, outcome, cleanupGuidance);
  if (outcome.conclusion !== "success") process.exitCode = 1;
}
