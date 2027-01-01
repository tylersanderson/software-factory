import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AUDIT_LOG_RELATIVE_PATH, verifyAuditChain, type AuditEntry } from "./audit.js";
import { FactoryError } from "./errors.js";
import { sanitizeProcessOutput } from "./output-safety.js";

/**
 * Verified-read analysis over `.factory/audit/audit.jsonl`. Every function
 * here either verifies the hash chain itself or accepts entries produced by
 * `readVerifiedAuditEntries`, so reports are derived solely from verified
 * audit entries. Audit records are local tamper-evident workflow evidence,
 * never approval, authorization, or merge eligibility.
 */

export interface AuditUsageTotals {
  /** Sums include only recorded values; missing usage is never estimated. */
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Agent steps that recorded at least one usage field. */
  recordedSteps: number;
  /** Agent steps with `usageUnavailable` or no usage fields at all. */
  unavailableSteps: number;
}

export interface AuditTracedStep {
  seq: number;
  timestamp: string;
  step: string;
  stepType: AuditEntry["stepType"];
  attempt: AuditEntry["attempt"];
  outcome: AuditEntry["outcome"];
  intentionalFailure: boolean;
  exitCode: number | null;
  detailCode?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  usageUnavailable?: boolean;
}

export interface AuditRunOriginFailure {
  seq: number;
  step: string;
  timestamp: string;
  detailCode?: string;
}

export interface AuditRunTrace {
  runId: string;
  steps: AuditTracedStep[];
  /** Earliest `fail_workflow` entry; downstream failures are reported separately. */
  originFailure?: AuditRunOriginFailure;
  /** Count of `fail_workflow` entries after the origin failure. */
  downstreamFailures: number;
  usage: AuditUsageTotals;
}

export interface AuditRunSummary {
  runId: string;
  firstTimestamp: string;
  terminalOutcome: AuditEntry["outcome"];
  pending: boolean;
  intentionalFailure: boolean;
}

export interface AuditAttemptMetrics {
  steps: number;
  passes: number;
  workflowFailures: number;
  punchesToHuman: number;
}

export interface AuditStepMetrics {
  step: string;
  firstPass: AuditAttemptMetrics;
  rerun: AuditAttemptMetrics;
}

export interface AuditReport {
  entries: number;
  runs: {
    total: number;
    completed: number;
    pending: number;
    passed: number;
    intentionalFailures: number;
    accidentalFailures: number;
  };
  rates: {
    /** passed / completed; null when no run has completed. */
    headline: number | null;
    /** passed / (passed + accidentalFailures); null when that denominator is zero. */
    clean: number | null;
  };
  steps: AuditStepMetrics[];
  /** Completed-or-pending runs in log order (deterministic). */
  trend: AuditRunSummary[];
  usage: AuditUsageTotals;
}

/**
 * Reads `.factory/audit/audit.jsonl` only after `verifyAuditChain` succeeds,
 * so callers never analyze tampered evidence. Missing/empty logs yield [].
 */
export function readVerifiedAuditEntries(projectRoot: string): AuditEntry[] {
  verifyAuditChain(projectRoot);
  const file = path.join(projectRoot, AUDIT_LOG_RELATIVE_PATH);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AuditEntry);
}

function usageTotalsFor(steps: AuditTracedStep[]): AuditUsageTotals {
  const totals: AuditUsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    recordedSteps: 0,
    unavailableSteps: 0,
  };
  for (const step of steps) {
    if (step.stepType !== "agent") continue;
    const recorded =
      step.inputTokens !== undefined ||
      step.outputTokens !== undefined ||
      step.costUsd !== undefined;
    if (recorded) {
      totals.recordedSteps += 1;
      totals.inputTokens += step.inputTokens ?? 0;
      totals.outputTokens += step.outputTokens ?? 0;
      totals.costUsd += step.costUsd ?? 0;
    }
    if (step.usageUnavailable === true || !recorded) totals.unavailableSteps += 1;
  }
  totals.costUsd = Number(totals.costUsd.toFixed(6));
  return totals;
}

function toTracedStep(entry: AuditEntry): AuditTracedStep {
  const step: AuditTracedStep = {
    seq: entry.seq,
    timestamp: entry.timestamp,
    step: entry.step,
    stepType: entry.stepType,
    attempt: entry.attempt,
    outcome: entry.outcome,
    intentionalFailure: entry.intentionalFailure,
    exitCode: entry.exitCode,
  };
  if (entry.detailCode !== undefined) step.detailCode = entry.detailCode;
  if (entry.stepType === "agent") {
    if (entry.model !== undefined) step.model = entry.model;
    if (entry.inputTokens !== undefined) step.inputTokens = entry.inputTokens;
    if (entry.outputTokens !== undefined) step.outputTokens = entry.outputTokens;
    if (entry.costUsd !== undefined) step.costUsd = entry.costUsd;
    if (entry.usageUnavailable !== undefined) step.usageUnavailable = entry.usageUnavailable;
  }
  return step;
}

/**
 * Traces one run-id through the verified log: ordered steps, the earliest
 * `fail_workflow` entry as the origin failure (distinct from downstream
 * failures), and per-run usage that omits non-agent steps and flags
 * unavailable agent usage rather than estimating it.
 */
export function traceAuditRun(projectRoot: string, runId: string): AuditRunTrace {
  if (typeof runId !== "string" || runId.length === 0) {
    throw new FactoryError("INVALID_INPUT", "audit trace requires a non-empty <run-id>");
  }
  const steps = readVerifiedAuditEntries(projectRoot)
    .filter((entry) => entry.runId === runId)
    .map(toTracedStep);
  if (steps.length === 0) {
    throw new FactoryError(
      "INVALID_INPUT",
      `no verified audit entries found for run-id '${runId}'`,
    );
  }
  const firstFailure = steps.find((step) => step.outcome === "fail_workflow");
  const originFailure: AuditRunOriginFailure | undefined = firstFailure
    ? {
        seq: firstFailure.seq,
        step: firstFailure.step,
        timestamp: firstFailure.timestamp,
        ...(firstFailure.detailCode !== undefined ? { detailCode: firstFailure.detailCode } : {}),
      }
    : undefined;
  return {
    runId,
    steps,
    ...(originFailure ? { originFailure } : {}),
    downstreamFailures: steps.filter(
      (step) => step.outcome === "fail_workflow" && step.seq !== firstFailure?.seq,
    ).length,
    usage: usageTotalsFor(steps),
  };
}

function emptyAttemptMetrics(): AuditAttemptMetrics {
  return { steps: 0, passes: 0, workflowFailures: 0, punchesToHuman: 0 };
}

function recordAttempt(bucket: AuditAttemptMetrics, outcome: AuditEntry["outcome"]): void {
  bucket.steps += 1;
  if (outcome === "pass") bucket.passes += 1;
  else if (outcome === "fail_workflow") bucket.workflowFailures += 1;
  else bucket.punchesToHuman += 1;
}

function rate(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Number((numerator / denominator).toFixed(4));
}

/**
 * Builds the deterministic end-to-end reliability report from verified audit
 * entries. Runs whose terminal entry is `punch_to_human` are still awaiting a
 * human decision and are excluded from the completed denominator; runs marked
 * `intentionalFailure` are reported separately from accidental failures.
 */
export function buildAuditReport(entries: AuditEntry[]): AuditReport {
  const runsById = new Map<string, AuditEntry[]>();
  for (const entry of entries) {
    const bucket = runsById.get(entry.runId);
    if (bucket) bucket.push(entry);
    else runsById.set(entry.runId, [entry]);
  }

  const trend: AuditRunSummary[] = [];
  const stepMetrics = new Map<string, AuditStepMetrics>();
  const usage = usageTotalsFor(entries.map(toTracedStep));
  let passed = 0;
  let intentionalFailures = 0;
  let accidentalFailures = 0;
  let pending = 0;

  for (const [runId, runEntries] of runsById) {
    const terminal = runEntries[runEntries.length - 1]!;
    const isPending = terminal.outcome === "punch_to_human";
    const intentional = runEntries.some((entry) => entry.intentionalFailure);
    trend.push({
      runId,
      firstTimestamp: runEntries[0]!.timestamp,
      terminalOutcome: terminal.outcome,
      pending: isPending,
      intentionalFailure: intentional,
    });
    if (isPending) {
      pending += 1;
    } else if (terminal.outcome === "pass") {
      passed += 1;
    } else if (intentional) {
      intentionalFailures += 1;
    } else {
      accidentalFailures += 1;
    }
    for (const entry of runEntries) {
      let metrics = stepMetrics.get(entry.step);
      if (!metrics) {
        metrics = {
          step: entry.step,
          firstPass: emptyAttemptMetrics(),
          rerun: emptyAttemptMetrics(),
        };
        stepMetrics.set(entry.step, metrics);
      }
      recordAttempt(
        entry.attempt === "first-pass" ? metrics.firstPass : metrics.rerun,
        entry.outcome,
      );
    }
  }

  const completed = runsById.size - pending;
  return {
    entries: entries.length,
    runs: {
      total: runsById.size,
      completed,
      pending,
      passed,
      intentionalFailures,
      accidentalFailures,
    },
    rates: {
      headline: rate(passed, completed),
      clean: rate(passed, passed + accidentalFailures),
    },
    steps: [...stepMetrics.values()].sort((a, b) => a.step.localeCompare(b.step)),
    trend,
    usage,
  };
}

function mdCell(value: string): string {
  const sanitized = sanitizeProcessOutput(value, 400).replaceAll("\n", " ").replaceAll("|", "\\|");
  return sanitized.trim();
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

/**
 * Renders an audit report as Markdown. Log-derived strings (run ids, step
 * names, detail codes, models) pass through the shared output sanitizer.
 */
export function formatAuditReportMarkdown(report: AuditReport): string {
  const lines: string[] = [
    "# sfactory audit report",
    "",
    `- Verified entries: ${report.entries}`,
    `- Runs: ${report.runs.total} total, ${report.runs.completed} completed, ${report.runs.pending} pending human`,
    `- Passed: ${report.runs.passed}; intentional failures: ${report.runs.intentionalFailures}; accidental failures: ${report.runs.accidentalFailures}`,
    `- E2E rate (headline): ${percent(report.rates.headline)}; clean (excluding intentional failures): ${percent(report.rates.clean)}`,
    `- Agent usage: ${report.usage.inputTokens} input tokens, ${report.usage.outputTokens} output tokens, $${report.usage.costUsd.toFixed(4)} recorded over ${report.usage.recordedSteps} agent step(s); ${report.usage.unavailableSteps} agent step(s) with unavailable usage`,
    "",
    "## Per-step metrics",
    "",
    "| Step | First-pass steps | First-pass pass | Rerun steps | Rerun pass |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const step of report.steps) {
    lines.push(
      `| ${mdCell(step.step)} | ${step.firstPass.steps} | ${step.firstPass.passes} | ${step.rerun.steps} | ${step.rerun.passes} |`,
    );
  }
  lines.push(
    "",
    "## Run trend (log order)",
    "",
    "| Run | Started | Terminal outcome | State |",
    "| --- | --- | --- | --- |",
  );
  for (const run of report.trend) {
    const state = run.pending
      ? "pending human"
      : run.intentionalFailure && run.terminalOutcome !== "pass"
        ? "intentional failure"
        : "completed";
    lines.push(
      `| ${mdCell(run.runId)} | ${run.firstTimestamp} | ${run.terminalOutcome} | ${state} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
