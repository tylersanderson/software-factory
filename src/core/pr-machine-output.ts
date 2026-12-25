import type { ControlPlaneCategory } from "./control-plane.js";
import type { ExecutionSensitiveMatch } from "./execution-sensitive.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import type { PrInspection } from "./pr-inspection.js";
import type {
  PrWatchCheck,
  PrWatchCheckConclusion,
  PrWatchCheckStatus,
  PrWatchOutcome,
  PrWatchRequiredCheck,
  PrWatchRequiredCheckProvider,
  PrWatchRequiredCheckStatus,
} from "./pr-watch.js";

export const PR_COMPACT_SAMPLE_LIMIT = 20;
export const PR_COMPACT_STRING_LIMIT = 300;
export const PR_COMPACT_URL_LIMIT = 500;

type ConclusionCountKey = PrWatchCheckConclusion | "none";

export interface CompactPrInspectionControlPlaneCategory {
  count: number;
  paths: string[];
  pathsOmitted: number;
}

export interface CompactPrInspectionRiskMatch {
  pattern: string;
  pathCount: number;
  paths: string[];
  pathsOmitted: number;
}

export interface CompactPrInspection extends Omit<
  PrInspection,
  "files" | "controlPlane" | "risk" | "title" | "authorLogin"
> {
  detail: "compact";
  title: string;
  authorLogin?: string;
  fileCount: number | null;
  observedFileCount: number;
  relevantPaths: string[];
  relevantPathsOmitted: number;
  controlPlane: {
    requiresException: boolean;
    pathCount: number;
    paths: string[];
    pathsOmitted: number;
    categories: Record<ControlPlaneCategory, CompactPrInspectionControlPlaneCategory>;
  };
  risk: {
    highRisk: boolean;
    effectiveHighRisk: boolean;
    matchCount: number;
    matches: CompactPrInspectionRiskMatch[];
    matchesOmitted: number;
    executionSensitiveCount: number;
    executionSensitive: ExecutionSensitiveMatch[];
    executionSensitiveOmitted: number;
  };
}

export interface CompactPrWatchCheckCounts {
  byStatus: Partial<Record<PrWatchCheckStatus, number>>;
  byConclusion: Partial<Record<ConclusionCountKey, number>>;
  nonSuccess: number;
}

export interface CompactPrWatchRequiredCheckCounts {
  byStatus: Partial<Record<PrWatchRequiredCheckStatus, number>>;
  byConclusion: Partial<Record<ConclusionCountKey, number>>;
  byProvider: Partial<Record<PrWatchRequiredCheckProvider, number>>;
  providerInspectable: {
    inspectable: number;
    notInspectable: number;
  };
  nonSuccess: number;
}

export interface CompactPrWatchOutcome {
  detail: "compact";
  status: PrWatchOutcome["status"];
  conclusion: PrWatchOutcome["conclusion"];
  timedOut: boolean;
  elapsedSeconds: number;
  checksIncomplete: boolean;
  requiredChecksIncomplete: boolean;
  checkCount: number;
  checks: PrWatchCheck[];
  omittedCheckCount: number;
  checkCounts: CompactPrWatchCheckCounts;
  requiredCheckCount: number;
  requiredChecks: PrWatchRequiredCheck[];
  omittedRequiredCheckCount: number;
  requiredCheckCounts: CompactPrWatchRequiredCheckCounts;
}

function boundedText(value: string, maxLength = PR_COMPACT_STRING_LIMIT): string {
  return sanitizeProcessOutput(value, maxLength);
}

function sample<T>(values: readonly T[], limit = PR_COMPACT_SAMPLE_LIMIT): T[] {
  return values.slice(0, limit);
}

function omittedCount(total: number, sampled: number): number {
  return Math.max(0, total - sampled);
}

function uniquePush(target: string[], seen: Set<string>, value: string): void {
  if (seen.has(value)) return;
  seen.add(value);
  target.push(value);
}

function changedPathUnion(inspection: PrInspection): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const file of inspection.files) {
    uniquePush(paths, seen, file.filename);
    if (file.previousFilename) uniquePush(paths, seen, file.previousFilename);
  }
  return paths;
}

function relevantChangedPaths(inspection: PrInspection): string[] {
  const allPaths = changedPathUnion(inspection);
  const allPathSet = new Set(allPaths);
  const prioritized: string[] = [];
  const seen = new Set<string>();
  const addPrioritized = (filePath: string) => {
    if (allPathSet.has(filePath)) uniquePush(prioritized, seen, filePath);
  };
  for (const filePath of inspection.controlPlane.paths) addPrioritized(filePath);
  for (const match of inspection.risk.executionSensitive) addPrioritized(match.path);
  for (const match of inspection.risk.matches) {
    for (const filePath of match.paths) addPrioritized(filePath);
  }
  for (const filePath of allPaths) uniquePush(prioritized, seen, filePath);
  return prioritized;
}

function compactControlPlaneCategories(
  categories: PrInspection["controlPlane"]["categories"],
): Record<ControlPlaneCategory, CompactPrInspectionControlPlaneCategory> {
  const result = {} as Record<ControlPlaneCategory, CompactPrInspectionControlPlaneCategory>;
  for (const category of ["ci-and-agent", "build-and-dependency", "repo-config"] as const) {
    const paths = categories[category];
    const sampled = sample(paths);
    result[category] = {
      count: paths.length,
      paths: sampled.map((filePath) => boundedText(filePath)),
      pathsOmitted: omittedCount(paths.length, sampled.length),
    };
  }
  return result;
}

function compactExecutionSensitive(
  matches: readonly ExecutionSensitiveMatch[],
): ExecutionSensitiveMatch[] {
  return sample(matches).map((match) => ({
    path: boundedText(match.path),
    reason: boundedText(match.reason),
  }));
}

export function compactPrInspection(inspection: PrInspection): CompactPrInspection {
  const relevantPaths = relevantChangedPaths(inspection);
  const sampledRelevantPaths = sample(relevantPaths);
  const controlPlanePaths = sample(inspection.controlPlane.paths);
  const riskMatches = sample(inspection.risk.matches).map((match) => {
    const paths = sample(match.paths);
    return {
      pattern: boundedText(match.pattern),
      pathCount: match.paths.length,
      paths: paths.map((filePath) => boundedText(filePath)),
      pathsOmitted: omittedCount(match.paths.length, paths.length),
    };
  });
  const executionSensitive = compactExecutionSensitive(inspection.risk.executionSensitive);
  const inspectionRest = { ...inspection } as Partial<PrInspection>;
  delete inspectionRest.files;
  delete inspectionRest.controlPlane;
  delete inspectionRest.risk;
  return {
    ...(inspectionRest as Omit<PrInspection, "files" | "controlPlane" | "risk">),
    detail: "compact",
    title: boundedText(inspection.title, 500),
    ...(inspection.authorLogin ? { authorLogin: boundedText(inspection.authorLogin) } : {}),
    headRefName: boundedText(inspection.headRefName),
    baseRefName: boundedText(inspection.baseRefName),
    fileCount:
      inspection.changedFiles ?? (inspection.filesIncomplete ? null : inspection.files.length),
    observedFileCount: inspection.files.length,
    relevantPaths: sampledRelevantPaths.map((filePath) => boundedText(filePath)),
    relevantPathsOmitted: omittedCount(relevantPaths.length, sampledRelevantPaths.length),
    controlPlane: {
      requiresException: inspection.controlPlane.requiresException,
      pathCount: inspection.controlPlane.paths.length,
      paths: controlPlanePaths.map((filePath) => boundedText(filePath)),
      pathsOmitted: omittedCount(inspection.controlPlane.paths.length, controlPlanePaths.length),
      categories: compactControlPlaneCategories(inspection.controlPlane.categories),
    },
    risk: {
      highRisk: inspection.risk.highRisk,
      effectiveHighRisk: inspection.risk.effectiveHighRisk,
      matchCount: inspection.risk.matches.length,
      matches: riskMatches,
      matchesOmitted: omittedCount(inspection.risk.matches.length, riskMatches.length),
      executionSensitiveCount: inspection.risk.executionSensitive.length,
      executionSensitive,
      executionSensitiveOmitted: omittedCount(
        inspection.risk.executionSensitive.length,
        executionSensitive.length,
      ),
    },
  };
}

function compactCheck(check: PrWatchCheck): PrWatchCheck {
  return {
    ...check,
    name: boundedText(check.name),
    workflowName: boundedText(check.workflowName),
    ...(check.url ? { url: boundedText(check.url, PR_COMPACT_URL_LIMIT) } : {}),
  };
}

function compactRequiredCheck(check: PrWatchRequiredCheck): PrWatchRequiredCheck {
  return {
    ...check,
    context: boundedText(check.context),
    ...(check.url ? { url: boundedText(check.url, PR_COMPACT_URL_LIMIT) } : {}),
  };
}

function countValues<K extends string>(values: readonly K[]): Partial<Record<K, number>> {
  const counts: Partial<Record<K, number>> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

function conclusionKey(conclusion: PrWatchCheckConclusion | null): ConclusionCountKey {
  return conclusion ?? "none";
}

function isNonSuccessTerminal(
  status: PrWatchCheckStatus | PrWatchRequiredCheckStatus,
  conclusion: PrWatchCheckConclusion | null,
): boolean {
  return status === "completed" && conclusion !== "success";
}

function prioritized<T>(values: readonly T[], priority: (value: T) => number): T[] {
  return values
    .map((value, index) => ({ value, index }))
    .sort((left, right) => priority(left.value) - priority(right.value) || left.index - right.index)
    .map((entry) => entry.value);
}

function checkPriority(check: PrWatchCheck): number {
  if (isNonSuccessTerminal(check.status, check.conclusion)) return 0;
  if (check.status !== "completed") return 1;
  return 2;
}

function requiredCheckPriority(check: PrWatchRequiredCheck): number {
  if (check.provider !== "github-actions" || !check.providerInspectable) return 0;
  if (check.status === "missing") return 1;
  if (isNonSuccessTerminal(check.status, check.conclusion)) return 2;
  if (check.status !== "completed") return 3;
  return 4;
}

function countChecks(checks: readonly PrWatchCheck[]): CompactPrWatchCheckCounts {
  return {
    byStatus: countValues(checks.map((check) => check.status)),
    byConclusion: countValues(checks.map((check) => conclusionKey(check.conclusion))),
    nonSuccess: checks.filter((check) => isNonSuccessTerminal(check.status, check.conclusion))
      .length,
  };
}

function countRequiredChecks(
  checks: readonly PrWatchRequiredCheck[],
): CompactPrWatchRequiredCheckCounts {
  return {
    byStatus: countValues(checks.map((check) => check.status)),
    byConclusion: countValues(checks.map((check) => conclusionKey(check.conclusion))),
    byProvider: countValues(checks.map((check) => check.provider)),
    providerInspectable: {
      inspectable: checks.filter((check) => check.providerInspectable).length,
      notInspectable: checks.filter((check) => !check.providerInspectable).length,
    },
    nonSuccess: checks.filter((check) => isNonSuccessTerminal(check.status, check.conclusion))
      .length,
  };
}

export function compactPrWatchOutcome(outcome: PrWatchOutcome): CompactPrWatchOutcome {
  const prioritizedChecks = prioritized(outcome.checks, checkPriority);
  const sampledChecks = sample(prioritizedChecks);
  const prioritizedRequiredChecks = prioritized(outcome.requiredChecks, requiredCheckPriority);
  const sampledRequiredChecks = sample(prioritizedRequiredChecks);
  return {
    detail: "compact",
    status: outcome.status,
    conclusion: outcome.conclusion,
    timedOut: outcome.timedOut,
    elapsedSeconds: outcome.elapsedSeconds,
    checksIncomplete: outcome.checksIncomplete,
    requiredChecksIncomplete: outcome.requiredChecksIncomplete,
    checkCount: outcome.checks.length,
    checks: sampledChecks.map(compactCheck),
    omittedCheckCount: omittedCount(outcome.checks.length, sampledChecks.length),
    checkCounts: countChecks(outcome.checks),
    requiredCheckCount: outcome.requiredChecks.length,
    requiredChecks: sampledRequiredChecks.map(compactRequiredCheck),
    omittedRequiredCheckCount: omittedCount(
      outcome.requiredChecks.length,
      sampledRequiredChecks.length,
    ),
    requiredCheckCounts: countRequiredChecks(outcome.requiredChecks),
  };
}
