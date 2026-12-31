import type { PrInspection } from "../../src/core/pr-inspection.js";
import type { PrMergeReadinessInput } from "../../src/core/pr-merge-readiness.js";
import type { PrWatchCheck, PrWatchSnapshot } from "../../src/core/pr-watch.js";

export const MERGE_READINESS_HEAD_SHA = "a".repeat(40);
export const MERGE_READINESS_BASE_SHA = "b".repeat(40);

export function mergeReadinessInspection(overrides: {
  merged?: boolean;
  filesIncomplete?: boolean;
  requiredExceptions?: Array<"untrusted" | "control-plane">;
  approved?: boolean;
  headBaseMismatch?: boolean;
  highRisk?: boolean;
  review?: PrInspection["review"];
}): PrInspection {
  const requiredExceptions = overrides.requiredExceptions ?? [];
  return {
    number: 55,
    title: "fixture pull request",
    authorLogin: "app/dependabot",
    headRefName: "feat/issue-42-example",
    headRefOid: MERGE_READINESS_HEAD_SHA,
    baseRefName: "main",
    baseRefOid: MERGE_READINESS_BASE_SHA,
    merged: overrides.merged ?? false,
    files: [{ filename: "src/example.ts" }],
    filesIncomplete: overrides.filesIncomplete ?? false,
    trust: {
      checkoutPolicy: "trusted-authors",
      authorTrusted: true,
      listedAuthorTrusted: true,
      requiresHostExecutionApproval: false,
      requiresUntrustedException: requiredExceptions.includes("untrusted"),
    },
    controlPlane: {
      paths: [],
      categories: { "ci-and-agent": [], "build-and-dependency": [], "repo-config": [] },
      requiresException: requiredExceptions.includes("control-plane"),
    },
    risk: {
      highRisk: overrides.highRisk ?? false,
      matches: overrides.highRisk ? [{ pattern: "src/**", paths: ["src/example.ts"] }] : [],
      executionSensitive: [],
      effectiveHighRisk: overrides.highRisk ?? false,
    },
    approval: {
      requiredExceptions,
      approved: overrides.approved ?? requiredExceptions.length === 0,
      problems: [],
      ...(overrides.headBaseMismatch ? { headBaseMismatch: true } : {}),
      escalation: { matched: requiredExceptions.length === 0, problems: [] },
    },
    review: overrides.review ?? {
      required: true,
      status: "fresh",
      warning: false,
      feature: { status: "fresh", problems: [] },
      integration: { required: false, status: "not-required", problems: [] },
      problems: [],
    },
  };
}

export function mergeReadinessCheck(
  conclusion: PrWatchCheck["conclusion"],
  status: PrWatchCheck["status"] = "completed",
): PrWatchCheck {
  return {
    name: "verify",
    workflowName: "CI",
    status,
    conclusion,
    runId: 1001,
    jobId: 2002,
  };
}

export function mergeReadinessInReviewIssue(): NonNullable<
  PrMergeReadinessInput["linkage"]["issue"]
> {
  return {
    number: 42,
    lifecycleLabels: ["factory:in-review"],
    lifecycleState: "factory:in-review",
    validLifecycleState: true,
    readyEvent: { event: "labeled", label: "factory:ready", actorLogin: "human-operator" },
    readySpecBinding: {
      state: "matched",
      algorithm: "sha256",
      canonicalization: "sfactory-issue-spec-v1",
      currentDigest: "0".repeat(64),
    },
    eventsIncomplete: false,
    confirmation: { state: "stable" },
  };
}

export function mergeReadinessBlockingReview(): PrInspection["review"] {
  return {
    required: true,
    status: "fresh",
    warning: false,
    severitySummary: {
      severityCounts: { critical: 1, high: 0, medium: 0, low: 2 },
      blockingFindings: 1,
    },
    feature: { status: "fresh", problems: [] },
    integration: { required: false, status: "not-required", problems: [] },
    problems: [],
  };
}

export function mergeReadinessMissingReview(): PrInspection["review"] {
  return {
    required: true,
    status: "missing",
    warning: true,
    feature: { status: "missing", problems: [] },
    integration: { required: false, status: "not-required", problems: [] },
    problems: [],
  };
}

export function mergeReadinessInput(
  overrides: {
    inspection?: PrInspection;
    prState?: string;
    snapshot?: PrWatchSnapshot;
    actionsError?: string;
    isolationAvailable?: boolean;
    isolationRequired?: boolean;
    isolationProvider?: PrMergeReadinessInput["isolation"]["provider"];
    metadataConfirmation?: PrMergeReadinessInput["metadataConfirmation"];
    branchIssue?: number | null;
    closingIssues?: number[];
    issue?: NonNullable<PrMergeReadinessInput["linkage"]["issue"]>;
    issueLoadError?: string;
  } = {},
): PrMergeReadinessInput {
  return {
    inspection: overrides.inspection ?? mergeReadinessInspection({}),
    prState: overrides.prState ?? "open",
    metadataConfirmation: overrides.metadataConfirmation ?? { state: "stable" },
    actions: overrides.actionsError
      ? { available: false, detail: overrides.actionsError }
      : {
          available: true,
          snapshot: overrides.snapshot ?? {
            checks: [mergeReadinessCheck("success")],
            checksIncomplete: false,
          },
        },
    isolation: {
      required: overrides.isolationRequired ?? true,
      available: overrides.isolationAvailable ?? true,
      provider: overrides.isolationProvider ?? "docker",
      state: "image-local",
      detail: "configured isolation is available",
    },
    linkage: {
      ...(overrides.branchIssue === null ? {} : { branchIssue: overrides.branchIssue ?? 42 }),
      closingIssues: overrides.closingIssues ?? [42],
      ...(overrides.issue ? { issue: overrides.issue } : {}),
      ...(overrides.issueLoadError ? { loadError: overrides.issueLoadError } : {}),
    },
    riskLabel: "risk:high",
  };
}
