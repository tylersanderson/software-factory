import { ghApiJson } from "./github-cli.js";
import { FactoryError } from "./errors.js";
import { isRecord } from "./json-util.js";

export const PR_WATCH_DEFAULT_TIMEOUT_SECONDS = 900;
export const PR_WATCH_DEFAULT_INTERVAL_SECONDS = 15;
export const PR_WATCH_MAX_TIMEOUT_SECONDS = 3600;
export const PR_WATCH_MAX_INTERVAL_SECONDS = 300;

const MAX_API_PAGES = 10;
const INITIAL_CHECKS_GRACE_MS = 30_000;

export type PrWatchCheckStatus = "queued" | "in_progress" | "pending" | "completed" | "unknown";

export type PrWatchCheckConclusion =
  | "success"
  | "failure"
  | "cancelled"
  | "skipped"
  | "neutral"
  | "timed_out"
  | "action_required"
  | "startup_failure"
  | "stale"
  | "indeterminate";

export type PrWatchStatus =
  "queued" | "in_progress" | "pending" | "completed" | "missing" | "unknown";

export interface PrWatchCheck {
  name: string;
  workflowName: string;
  status: PrWatchCheckStatus;
  conclusion: PrWatchCheckConclusion | null;
  runId: number;
  jobId?: number;
  url?: string;
}

export interface PrWatchSnapshot {
  checks: PrWatchCheck[];
  checksIncomplete: boolean;
}

export interface PrWatchOutcome extends PrWatchSnapshot {
  status: PrWatchStatus;
  conclusion: PrWatchCheckConclusion | null;
  timedOut: boolean;
  elapsedSeconds: number;
}

export interface PrWatchTiming {
  timeoutSeconds: number;
  intervalSeconds: number;
}

function boundedSeconds(
  value: number | undefined,
  fallback: number,
  maximum: number,
  label: string,
): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > maximum) {
    throw new FactoryError(
      "INVALID_INPUT",
      `${label} must be an integer between 1 and ${maximum} seconds`,
    );
  }
  return resolved;
}

export function validatePrWatchTiming(input: {
  timeoutSeconds?: number;
  intervalSeconds?: number;
}): PrWatchTiming {
  return {
    timeoutSeconds: boundedSeconds(
      input.timeoutSeconds,
      PR_WATCH_DEFAULT_TIMEOUT_SECONDS,
      PR_WATCH_MAX_TIMEOUT_SECONDS,
      "--timeout-seconds",
    ),
    intervalSeconds: boundedSeconds(
      input.intervalSeconds,
      PR_WATCH_DEFAULT_INTERVAL_SECONDS,
      PR_WATCH_MAX_INTERVAL_SECONDS,
      "--interval-seconds",
    ),
  };
}

function normalizeStatus(value: unknown): PrWatchCheckStatus {
  if (value === "completed") return "completed";
  if (value === "in_progress") return "in_progress";
  if (value === "queued") return "queued";
  if (value === "pending" || value === "requested" || value === "waiting") return "pending";
  return "unknown";
}

function normalizeConclusion(value: unknown): PrWatchCheckConclusion | null {
  if (value === null || value === undefined || value === "") return null;
  if (
    value === "success" ||
    value === "failure" ||
    value === "cancelled" ||
    value === "skipped" ||
    value === "neutral" ||
    value === "timed_out" ||
    value === "action_required" ||
    value === "startup_failure" ||
    value === "stale"
  ) {
    return value;
  }
  return "indeterminate";
}

function aggregateStatus(checks: PrWatchCheck[]): PrWatchStatus {
  if (checks.length === 0) return "missing";
  if (checks.some((check) => check.status === "in_progress")) return "in_progress";
  if (checks.some((check) => check.status === "pending")) return "pending";
  if (checks.some((check) => check.status === "queued")) return "queued";
  if (checks.some((check) => check.status === "unknown")) return "unknown";
  return "completed";
}

function terminalConclusion(
  checks: PrWatchCheck[],
  checksIncomplete: boolean,
): PrWatchCheckConclusion {
  const conclusions = checks.map((check) => check.conclusion ?? "indeterminate");
  for (const conclusion of [
    "failure",
    "cancelled",
    "timed_out",
    "action_required",
    "startup_failure",
    "stale",
    "neutral",
    "indeterminate",
  ] as const) {
    if (conclusions.includes(conclusion)) return conclusion;
  }
  const nonSkipped = conclusions.filter((conclusion) => conclusion !== "skipped");
  if (nonSkipped.length === 0) return checksIncomplete ? "indeterminate" : "skipped";
  if (!checksIncomplete && nonSkipped.every((conclusion) => conclusion === "success")) {
    return "success";
  }
  return "indeterminate";
}

function roundedElapsedSeconds(elapsedSeconds: number): number {
  return Math.max(0, Math.round(elapsedSeconds * 1000) / 1000);
}

export function summarizePrWatchChecks(
  snapshot: PrWatchSnapshot,
  elapsedSeconds: number,
  timedOut: boolean,
): PrWatchOutcome {
  const status = aggregateStatus(snapshot.checks);
  let conclusion: PrWatchCheckConclusion | null = null;
  if (timedOut) {
    conclusion = "indeterminate";
  } else if (status === "missing") {
    conclusion = "indeterminate";
  } else if (status === "completed") {
    conclusion = terminalConclusion(snapshot.checks, snapshot.checksIncomplete);
  }
  return {
    checks: snapshot.checks,
    checksIncomplete: snapshot.checksIncomplete,
    status,
    conclusion,
    timedOut,
    elapsedSeconds: roundedElapsedSeconds(elapsedSeconds),
  };
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function pollPrWatchSnapshots(options: {
  timeoutSeconds: number;
  intervalSeconds: number;
  loadSnapshot: () => PrWatchSnapshot;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}): Promise<PrWatchOutcome> {
  const timing = validatePrWatchTiming(options);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = timing.timeoutSeconds * 1000;
  const intervalMs = timing.intervalSeconds * 1000;
  const started = now();
  let waitingForInitialChecks = true;

  for (;;) {
    const snapshot = options.loadSnapshot();
    const elapsedMs = Math.max(0, now() - started);
    const outcome = summarizePrWatchChecks(snapshot, elapsedMs / 1000, false);
    if (outcome.status === "completed") return outcome;
    if (outcome.status === "missing") {
      if (!waitingForInitialChecks || snapshot.checksIncomplete) return outcome;
    } else {
      waitingForInitialChecks = false;
    }

    const deadlineMs = waitingForInitialChecks
      ? Math.min(INITIAL_CHECKS_GRACE_MS, timeoutMs)
      : timeoutMs;
    if (elapsedMs >= deadlineMs) {
      return deadlineMs < timeoutMs
        ? outcome
        : summarizePrWatchChecks(snapshot, elapsedMs / 1000, true);
    }
    await sleep(Math.min(intervalMs, deadlineMs - elapsedMs));
  }
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `invalid or missing ${field} in GitHub Actions data`,
    );
  }
  return value;
}

function optionalUrl(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

interface WorkflowRun {
  id: number;
  name: string;
  status: PrWatchCheckStatus;
  conclusion: PrWatchCheckConclusion | null;
  url?: string;
}

function parseWorkflowRun(value: unknown): WorkflowRun {
  if (!isRecord(value)) {
    throw new FactoryError("GITHUB_API_ERROR", "invalid workflow run entry in GitHub Actions data");
  }
  const id = requirePositiveInteger(value.id, "workflow run id");
  const workflowId =
    typeof value.workflow_id === "number" && Number.isSafeInteger(value.workflow_id)
      ? value.workflow_id
      : id;
  const name =
    typeof value.name === "string" && value.name.length > 0 ? value.name : `workflow ${workflowId}`;
  const url = optionalUrl(value.html_url);
  return {
    id,
    name,
    status: normalizeStatus(value.status),
    conclusion: normalizeConclusion(value.conclusion),
    ...(url ? { url } : {}),
  };
}

function parseWorkflowRunPage(value: unknown): WorkflowRun[] {
  if (!isRecord(value) || !Array.isArray(value.workflow_runs)) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      "invalid workflow run list shape returned by GitHub",
    );
  }
  return value.workflow_runs.map(parseWorkflowRun);
}

function parseJobPage(value: unknown): Record<string, unknown>[] {
  if (!isRecord(value) || !Array.isArray(value.jobs)) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      "invalid workflow job list shape returned by GitHub",
    );
  }
  for (const job of value.jobs) {
    if (!isRecord(job)) {
      throw new FactoryError(
        "GITHUB_API_ERROR",
        "invalid workflow job entry in GitHub Actions data",
      );
    }
  }
  return value.jobs as Record<string, unknown>[];
}

function fetchWorkflowRuns(
  primaryRoot: string,
  remote: string,
  headSha: string,
): {
  runs: WorkflowRun[];
  incomplete: boolean;
} {
  const runs: WorkflowRun[] = [];
  let incomplete = false;
  for (let page = 1; page <= MAX_API_PAGES; page += 1) {
    const raw = ghApiJson(
      primaryRoot,
      remote,
      `actions/runs?head_sha=${headSha}&per_page=100&page=${page}`,
      "workflow runs for the exact PR head SHA",
    );
    const pageRuns = parseWorkflowRunPage(raw);
    runs.push(...pageRuns);
    if (pageRuns.length < 100) break;
    if (page === MAX_API_PAGES) incomplete = true;
  }
  return { runs, incomplete };
}

function fetchWorkflowJobs(
  primaryRoot: string,
  remote: string,
  run: WorkflowRun,
): { jobs: Record<string, unknown>[]; incomplete: boolean } {
  const jobs: Record<string, unknown>[] = [];
  let incomplete = false;
  for (let page = 1; page <= MAX_API_PAGES; page += 1) {
    const raw = ghApiJson(
      primaryRoot,
      remote,
      `actions/runs/${run.id}/jobs?per_page=100&page=${page}`,
      `jobs for workflow run ${run.id}`,
    );
    const pageJobs = parseJobPage(raw);
    jobs.push(...pageJobs);
    if (pageJobs.length < 100) break;
    if (page === MAX_API_PAGES) incomplete = true;
  }
  return { jobs, incomplete };
}

export function fetchPrActionsSnapshot(
  primaryRoot: string,
  remote: string,
  headSha: string,
): PrWatchSnapshot {
  const { runs, incomplete: runsIncomplete } = fetchWorkflowRuns(primaryRoot, remote, headSha);
  const checks: PrWatchCheck[] = [];
  let checksIncomplete = runsIncomplete;
  for (const run of runs) {
    const { jobs, incomplete: jobsIncomplete } = fetchWorkflowJobs(primaryRoot, remote, run);
    if (jobsIncomplete) checksIncomplete = true;
    if (jobs.length === 0) {
      checks.push({
        name: run.name,
        workflowName: run.name,
        status: run.status,
        conclusion: run.conclusion,
        runId: run.id,
        ...(run.url ? { url: run.url } : {}),
      });
      continue;
    }
    for (const job of jobs) {
      const jobId = requirePositiveInteger(job.id, `job id for workflow run ${run.id}`);
      const name = typeof job.name === "string" && job.name.length > 0 ? job.name : `job ${jobId}`;
      const url = optionalUrl(job.html_url);
      checks.push({
        name,
        workflowName: run.name,
        status: normalizeStatus(job.status),
        conclusion: normalizeConclusion(job.conclusion),
        runId: run.id,
        jobId,
        ...(url ? { url } : {}),
      });
    }
  }
  checks.sort((left, right) =>
    `${left.workflowName}\0${left.name}\0${left.runId}\0${left.jobId ?? 0}`.localeCompare(
      `${right.workflowName}\0${right.name}\0${right.runId}\0${right.jobId ?? 0}`,
    ),
  );
  return { checks, checksIncomplete };
}

export async function watchPrActionsChecks(
  primaryRoot: string,
  remote: string,
  headSha: string,
  timing: PrWatchTiming,
): Promise<PrWatchOutcome> {
  return pollPrWatchSnapshots({
    timeoutSeconds: timing.timeoutSeconds,
    intervalSeconds: timing.intervalSeconds,
    loadSnapshot: () => fetchPrActionsSnapshot(primaryRoot, remote, headSha),
  });
}
