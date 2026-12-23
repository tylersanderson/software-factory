import { ghApiJson, ghApiJsonAttempt } from "./github-cli.js";
import { FactoryError } from "./errors.js";
import { isRecord } from "./json-util.js";

export const PR_WATCH_DEFAULT_TIMEOUT_SECONDS = 900;
export const PR_WATCH_DEFAULT_INTERVAL_SECONDS = 15;
export const PR_WATCH_MAX_TIMEOUT_SECONDS = 3600;
export const PR_WATCH_MAX_INTERVAL_SECONDS = 300;

const MAX_API_PAGES = 10;
const INITIAL_CHECKS_GRACE_MS = 30_000;
const GITHUB_ACTIONS_APP_ID = 15368;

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

export type PrWatchRequiredCheckProvider = "github-actions" | "external" | "unknown";
export type PrWatchRequiredCheckStatus = PrWatchCheckStatus | "missing";

export interface PrWatchRequiredCheck {
  context: string;
  provider: PrWatchRequiredCheckProvider;
  providerInspectable: boolean;
  status: PrWatchRequiredCheckStatus;
  conclusion: PrWatchCheckConclusion | null;
  url?: string;
}

export interface PrWatchSnapshot {
  checks: PrWatchCheck[];
  checksIncomplete: boolean;
  requiredChecks?: PrWatchRequiredCheck[];
  requiredChecksIncomplete?: boolean;
}

export interface PrWatchOutcome extends PrWatchSnapshot {
  requiredChecks: PrWatchRequiredCheck[];
  requiredChecksIncomplete: boolean;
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

function aggregateStatus(
  checks: PrWatchCheck[],
  requiredChecks: PrWatchRequiredCheck[],
): PrWatchStatus {
  if (checks.length === 0) return "missing";
  const statuses: PrWatchRequiredCheckStatus[] = [
    ...checks.map((check) => check.status),
    ...requiredChecks.map((check) => check.status),
  ];
  if (statuses.includes("in_progress")) return "in_progress";
  if (statuses.includes("pending") || statuses.includes("missing")) return "pending";
  if (statuses.includes("queued")) return "queued";
  if (statuses.includes("unknown")) return "unknown";
  return "completed";
}

function requiredCheckTerminalConclusion(check: PrWatchRequiredCheck): PrWatchCheckConclusion {
  if (check.provider !== "github-actions" || !check.providerInspectable) return "indeterminate";
  return check.conclusion ?? "indeterminate";
}

function terminalConclusion(
  checks: PrWatchCheck[],
  checksIncomplete: boolean,
  requiredChecks: PrWatchRequiredCheck[],
  requiredChecksIncomplete: boolean,
): PrWatchCheckConclusion {
  if (requiredChecksIncomplete) return "indeterminate";
  const conclusions = [
    ...checks.map((check) => check.conclusion ?? "indeterminate"),
    ...requiredChecks.map(requiredCheckTerminalConclusion),
  ];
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
  const incomplete = checksIncomplete;
  const nonSkipped = conclusions.filter((conclusion) => conclusion !== "skipped");
  if (nonSkipped.length === 0) return incomplete ? "indeterminate" : "skipped";
  if (!incomplete && nonSkipped.every((conclusion) => conclusion === "success")) {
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
  const requiredChecks = snapshot.requiredChecks ?? [];
  const requiredChecksIncomplete = snapshot.requiredChecksIncomplete === true;
  const status = aggregateStatus(snapshot.checks, requiredChecks);
  let conclusion: PrWatchCheckConclusion | null = null;
  if (timedOut) {
    conclusion = "indeterminate";
  } else if (status === "missing") {
    conclusion = "indeterminate";
  } else if (status === "completed") {
    conclusion = terminalConclusion(
      snapshot.checks,
      snapshot.checksIncomplete,
      requiredChecks,
      requiredChecksIncomplete,
    );
  }
  return {
    checks: snapshot.checks,
    checksIncomplete: snapshot.checksIncomplete,
    requiredChecks,
    requiredChecksIncomplete,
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

interface RequiredCheckDefinition {
  context: string;
  integrationId?: number;
  integrationConflict: boolean;
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function addRequiredDefinition(
  definitions: Map<string, RequiredCheckDefinition>,
  context: string,
  integrationId: number | undefined,
): void {
  const existing = definitions.get(context);
  if (!existing) {
    definitions.set(context, {
      context,
      ...(integrationId === undefined ? {} : { integrationId }),
      integrationConflict: false,
    });
    return;
  }
  if (existing.integrationId !== integrationId) {
    existing.integrationConflict = true;
    if (existing.integrationId === undefined && integrationId !== undefined) {
      existing.integrationId = integrationId;
    }
  }
}

function parseRulesetRequiredDefinitions(value: unknown): {
  definitions: Array<{ context: string; integrationId?: number }>;
  invalid: boolean;
} {
  if (!Array.isArray(value)) return { definitions: [], invalid: true };
  const definitions: Array<{ context: string; integrationId?: number }> = [];
  let invalid = false;
  for (const rule of value) {
    if (!isRecord(rule)) {
      invalid = true;
      continue;
    }
    if (rule.type !== "required_status_checks") continue;
    if (!isRecord(rule.parameters) || !Array.isArray(rule.parameters.required_status_checks)) {
      invalid = true;
      continue;
    }
    for (const entry of rule.parameters.required_status_checks) {
      if (!isRecord(entry) || typeof entry.context !== "string" || entry.context.length === 0) {
        invalid = true;
        continue;
      }
      let integrationId: number | undefined;
      if (entry.integration_id !== undefined && entry.integration_id !== null) {
        integrationId = optionalPositiveInteger(entry.integration_id);
        if (integrationId === undefined) {
          invalid = true;
          continue;
        }
      }
      definitions.push({
        context: entry.context,
        ...(integrationId === undefined ? {} : { integrationId }),
      });
    }
  }
  return { definitions, invalid };
}

function fetchRulesetRequiredDefinitions(
  primaryRoot: string,
  remote: string,
  baseRef: string,
): { definitions: Map<string, RequiredCheckDefinition>; incomplete: boolean } {
  const definitions = new Map<string, RequiredCheckDefinition>();
  let incomplete = false;
  const encodedBaseRef = encodeURIComponent(baseRef);
  for (let page = 1; page <= MAX_API_PAGES; page += 1) {
    const attempt = ghApiJsonAttempt(
      primaryRoot,
      remote,
      `rules/branches/${encodedBaseRef}?per_page=100&page=${page}`,
    );
    if (!attempt.ok) {
      incomplete = true;
      break;
    }
    const parsed = parseRulesetRequiredDefinitions(attempt.value);
    if (parsed.invalid) incomplete = true;
    for (const definition of parsed.definitions) {
      addRequiredDefinition(definitions, definition.context, definition.integrationId);
    }
    const pageLength = Array.isArray(attempt.value) ? attempt.value.length : 0;
    if (pageLength < 100) break;
    if (page === MAX_API_PAGES) incomplete = true;
  }
  return { definitions, incomplete };
}

function branchProtectionNotFound(stdout: string, stderr: string): boolean {
  if (stderr.toLowerCase().includes("branch not protected")) return true;
  try {
    const parsed = JSON.parse(stdout) as unknown;
    return (
      isRecord(parsed) &&
      typeof parsed.message === "string" &&
      parsed.message.toLowerCase().includes("branch not protected")
    );
  } catch {
    return false;
  }
}

function parseProtectionRequiredDefinitions(value: unknown): {
  definitions: Array<{ context: string; integrationId?: number }>;
  invalid: boolean;
} {
  if (!isRecord(value)) return { definitions: [], invalid: true };
  const byContext = new Map<string, number | undefined>();
  let invalid = false;
  if (value.checks !== undefined) {
    if (!Array.isArray(value.checks)) {
      invalid = true;
    } else {
      for (const entry of value.checks) {
        if (!isRecord(entry) || typeof entry.context !== "string" || entry.context.length === 0) {
          invalid = true;
          continue;
        }
        let integrationId: number | undefined;
        if (entry.app_id !== undefined && entry.app_id !== null) {
          integrationId = optionalPositiveInteger(entry.app_id);
          if (integrationId === undefined) {
            invalid = true;
            continue;
          }
        }
        byContext.set(entry.context, integrationId);
      }
    }
  }
  if (value.contexts !== undefined) {
    if (!Array.isArray(value.contexts)) {
      invalid = true;
    } else {
      for (const context of value.contexts) {
        if (typeof context !== "string" || context.length === 0) {
          invalid = true;
          continue;
        }
        if (!byContext.has(context)) byContext.set(context, undefined);
      }
    }
  }
  return {
    definitions: [...byContext.entries()].map(([context, integrationId]) => ({
      context,
      ...(integrationId === undefined ? {} : { integrationId }),
    })),
    invalid,
  };
}

function fetchProtectionRequiredDefinitions(
  primaryRoot: string,
  remote: string,
  baseRef: string,
): { definitions: Map<string, RequiredCheckDefinition>; incomplete: boolean } {
  const definitions = new Map<string, RequiredCheckDefinition>();
  const encodedBaseRef = encodeURIComponent(baseRef);
  const attempt = ghApiJsonAttempt(
    primaryRoot,
    remote,
    `branches/${encodedBaseRef}/protection/required_status_checks`,
  );
  if (!attempt.ok) {
    if (attempt.reason === "command" && branchProtectionNotFound(attempt.stdout, attempt.stderr)) {
      return { definitions, incomplete: false };
    }
    return { definitions, incomplete: true };
  }
  const parsed = parseProtectionRequiredDefinitions(attempt.value);
  for (const definition of parsed.definitions) {
    addRequiredDefinition(definitions, definition.context, definition.integrationId);
  }
  return { definitions, incomplete: parsed.invalid };
}

function mergeRequiredDefinitions(
  target: Map<string, RequiredCheckDefinition>,
  source: Map<string, RequiredCheckDefinition>,
): void {
  for (const definition of source.values()) {
    addRequiredDefinition(target, definition.context, definition.integrationId);
  }
}

interface CheckRunEvidence {
  id: number;
  name: string;
  status: PrWatchCheckStatus;
  conclusion: PrWatchCheckConclusion | null;
  url?: string;
  appId?: number;
  appSlug?: string;
}

function parseCheckRunEvidence(value: unknown, headSha: string): CheckRunEvidence | undefined {
  if (!isRecord(value) || typeof value.name !== "string" || value.name.length === 0) {
    return undefined;
  }
  if (
    typeof value.head_sha !== "string" ||
    value.head_sha.toLowerCase() !== headSha.toLowerCase()
  ) {
    return undefined;
  }
  const id = optionalPositiveInteger(value.id) ?? 0;
  const url = optionalUrl(value.html_url);
  const app = isRecord(value.app) ? value.app : undefined;
  const appId = app ? optionalPositiveInteger(app.id) : undefined;
  const appSlug = app && typeof app.slug === "string" && app.slug.length > 0 ? app.slug : undefined;
  return {
    id,
    name: value.name,
    status: normalizeStatus(value.status),
    conclusion: normalizeConclusion(value.conclusion),
    ...(url ? { url } : {}),
    ...(appId === undefined ? {} : { appId }),
    ...(appSlug === undefined ? {} : { appSlug }),
  };
}

function fetchCheckRunEvidence(
  primaryRoot: string,
  remote: string,
  headSha: string,
): { checkRuns: CheckRunEvidence[]; incomplete: boolean } {
  const checkRuns: CheckRunEvidence[] = [];
  let incomplete = false;
  let expectedTotal: number | undefined;
  for (let page = 1; page <= MAX_API_PAGES; page += 1) {
    const attempt = ghApiJsonAttempt(
      primaryRoot,
      remote,
      `commits/${headSha}/check-runs?per_page=100&page=${page}`,
    );
    if (!attempt.ok || !isRecord(attempt.value) || !Array.isArray(attempt.value.check_runs)) {
      incomplete = true;
      break;
    }
    if (
      typeof attempt.value.total_count === "number" &&
      Number.isSafeInteger(attempt.value.total_count)
    ) {
      expectedTotal = attempt.value.total_count;
    }
    for (const entry of attempt.value.check_runs) {
      const parsed = parseCheckRunEvidence(entry, headSha);
      if (!parsed) incomplete = true;
      else checkRuns.push(parsed);
    }
    if (attempt.value.check_runs.length < 100) break;
    if (page === MAX_API_PAGES) incomplete = true;
  }
  if (expectedTotal !== undefined && expectedTotal !== checkRuns.length) incomplete = true;
  return { checkRuns, incomplete };
}

interface CommitStatusEvidence {
  context: string;
  status: PrWatchCheckStatus;
  conclusion: PrWatchCheckConclusion | null;
  url?: string;
}

function parseCommitStatusEvidence(value: unknown): CommitStatusEvidence | undefined {
  if (!isRecord(value) || typeof value.context !== "string" || value.context.length === 0) {
    return undefined;
  }
  const url = optionalUrl(value.target_url);
  let status: PrWatchCheckStatus;
  let conclusion: PrWatchCheckConclusion | null;
  if (value.state === "success") {
    status = "completed";
    conclusion = "success";
  } else if (value.state === "failure" || value.state === "error") {
    status = "completed";
    conclusion = "failure";
  } else if (value.state === "pending") {
    status = "pending";
    conclusion = null;
  } else {
    status = "unknown";
    conclusion = "indeterminate";
  }
  return { context: value.context, status, conclusion, ...(url ? { url } : {}) };
}

function fetchCommitStatusEvidence(
  primaryRoot: string,
  remote: string,
  headSha: string,
): { statuses: CommitStatusEvidence[]; incomplete: boolean } {
  const statuses: CommitStatusEvidence[] = [];
  let incomplete = false;
  for (let page = 1; page <= MAX_API_PAGES; page += 1) {
    const attempt = ghApiJsonAttempt(
      primaryRoot,
      remote,
      `commits/${headSha}/statuses?per_page=100&page=${page}`,
    );
    if (!attempt.ok || !Array.isArray(attempt.value)) {
      incomplete = true;
      break;
    }
    for (const entry of attempt.value) {
      const parsed = parseCommitStatusEvidence(entry);
      if (!parsed) incomplete = true;
      else statuses.push(parsed);
    }
    if (attempt.value.length < 100) break;
    if (page === MAX_API_PAGES) incomplete = true;
  }
  return { statuses, incomplete };
}

function providerForIntegration(integrationId: number | undefined): PrWatchRequiredCheckProvider {
  if (integrationId === undefined) return "unknown";
  return integrationId === GITHUB_ACTIONS_APP_ID ? "github-actions" : "external";
}

function providerForApp(
  appId: number | undefined,
  appSlug: string | undefined,
): PrWatchRequiredCheckProvider {
  if (appId === GITHUB_ACTIONS_APP_ID || appSlug === "github-actions") return "github-actions";
  if (appId !== undefined || appSlug !== undefined) return "external";
  return "unknown";
}

function latestMatchingCheckRun(
  context: string,
  checkRuns: CheckRunEvidence[],
): CheckRunEvidence | undefined {
  return checkRuns
    .filter((checkRun) => checkRun.name === context)
    .sort((left, right) => right.id - left.id)[0];
}

function latestMatchingCommitStatus(
  context: string,
  statuses: CommitStatusEvidence[],
): CommitStatusEvidence | undefined {
  return statuses.find((status) => status.context === context);
}

function classifyRequiredCheck(
  definition: RequiredCheckDefinition,
  checkRuns: CheckRunEvidence[],
  statuses: CommitStatusEvidence[],
): PrWatchRequiredCheck {
  const checkRun = latestMatchingCheckRun(definition.context, checkRuns);
  const commitStatus = latestMatchingCommitStatus(definition.context, statuses);
  const expectedProvider = providerForIntegration(definition.integrationId);
  let provider = definition.integrationConflict ? "unknown" : expectedProvider;
  let providerInspectable = !definition.integrationConflict && expectedProvider !== "unknown";
  let status: PrWatchRequiredCheckStatus = "missing";
  let conclusion: PrWatchCheckConclusion | null = null;
  let url: string | undefined;

  if (checkRun) {
    const actualProvider = providerForApp(checkRun.appId, checkRun.appSlug);
    if (definition.integrationConflict) {
      provider = "unknown";
      providerInspectable = false;
    } else if (definition.integrationId !== undefined) {
      const providerMatches =
        checkRun.appId === definition.integrationId ||
        (definition.integrationId === GITHUB_ACTIONS_APP_ID && actualProvider === "github-actions");
      provider = providerMatches ? expectedProvider : "unknown";
      providerInspectable = providerMatches;
    } else {
      provider = actualProvider;
      providerInspectable = actualProvider !== "unknown";
    }
    status = checkRun.status;
    conclusion = checkRun.conclusion;
    url = checkRun.url;
  } else if (commitStatus) {
    providerInspectable = false;
    status = commitStatus.status;
    conclusion = commitStatus.conclusion;
    url = commitStatus.url;
  }

  return {
    context: definition.context,
    provider,
    providerInspectable,
    status,
    conclusion,
    ...(url ? { url } : {}),
  };
}

interface RequiredCheckDefinitionsResult {
  definitions: Map<string, RequiredCheckDefinition>;
  incomplete: boolean;
}

function fetchRequiredCheckDefinitions(
  primaryRoot: string,
  remote: string,
  baseRef: string,
): RequiredCheckDefinitionsResult {
  const ruleset = fetchRulesetRequiredDefinitions(primaryRoot, remote, baseRef);
  const protection = fetchProtectionRequiredDefinitions(primaryRoot, remote, baseRef);
  const definitions = new Map<string, RequiredCheckDefinition>();
  mergeRequiredDefinitions(definitions, ruleset.definitions);
  mergeRequiredDefinitions(definitions, protection.definitions);
  return {
    definitions,
    incomplete: ruleset.incomplete || protection.incomplete,
  };
}

function fetchRequiredChecks(
  primaryRoot: string,
  remote: string,
  baseRef: string,
  headSha: string,
  cachedDefinitions?: RequiredCheckDefinitionsResult,
): { requiredChecks: PrWatchRequiredCheck[]; incomplete: boolean } {
  const definitionResult =
    cachedDefinitions ?? fetchRequiredCheckDefinitions(primaryRoot, remote, baseRef);
  const definitions = definitionResult.definitions;
  let incomplete = definitionResult.incomplete;
  if (definitions.size === 0) return { requiredChecks: [], incomplete };

  const checkRuns = fetchCheckRunEvidence(primaryRoot, remote, headSha);
  const statuses = fetchCommitStatusEvidence(primaryRoot, remote, headSha);
  incomplete = incomplete || checkRuns.incomplete || statuses.incomplete;
  const requiredChecks = [...definitions.values()]
    .map((definition) => classifyRequiredCheck(definition, checkRuns.checkRuns, statuses.statuses))
    .sort((left, right) => left.context.localeCompare(right.context));
  return { requiredChecks, incomplete };
}

export function fetchPrActionsSnapshot(
  primaryRoot: string,
  remote: string,
  headSha: string,
  baseRef: string,
  requiredDefinitions?: RequiredCheckDefinitionsResult,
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
  const required = fetchRequiredChecks(primaryRoot, remote, baseRef, headSha, requiredDefinitions);
  return {
    checks,
    checksIncomplete,
    requiredChecks: required.requiredChecks,
    requiredChecksIncomplete: required.incomplete,
  };
}

export async function watchPrActionsChecks(
  primaryRoot: string,
  remote: string,
  headSha: string,
  timing: PrWatchTiming,
  baseRef: string,
): Promise<PrWatchOutcome> {
  let requiredDefinitions: RequiredCheckDefinitionsResult | undefined;
  return pollPrWatchSnapshots({
    timeoutSeconds: timing.timeoutSeconds,
    intervalSeconds: timing.intervalSeconds,
    loadSnapshot: () => {
      if (!requiredDefinitions || requiredDefinitions.incomplete) {
        requiredDefinitions = fetchRequiredCheckDefinitions(primaryRoot, remote, baseRef);
      }
      return fetchPrActionsSnapshot(primaryRoot, remote, headSha, baseRef, requiredDefinitions);
    },
  });
}
