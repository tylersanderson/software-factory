import type { FactoryConfig, IsolationConfig } from "./config.js";
import {
  probeIsolationProvider,
  type IsolationProviderProbe,
  type IsolationProbeState,
} from "./isolation.js";
import {
  fetchIssueLabelEvents,
  fetchIssueMetadata,
  inspectIssueLifecycle,
  type LabelEvent,
  type LifecycleLabel,
} from "./lifecycle.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { inspectPrMetadata, type PrInspection } from "./pr-inspection.js";
import { fetchPrHeadMetadata, fetchPrMetadata, type PrMetadata } from "./pr-metadata.js";
import {
  fetchPrActionsSnapshot,
  summarizePrWatchChecks,
  type PrWatchCheckConclusion,
  type PrWatchSnapshot,
  type PrWatchStatus,
} from "./pr-watch.js";
import { issueNumberFromBranch } from "./slug.js";

export type PrMergeReadinessStatus = "blocked" | "ready" | "indeterminate";
export type PrMergeReadinessImpact = "blocker" | "indeterminate" | "warning";

export type PrMergeReadinessReasonCode =
  | "pr-not-open"
  | "pr-metadata-changed"
  | "pr-metadata-unavailable"
  | "files-incomplete"
  | "approval-missing"
  | "approval-head-base-mismatch"
  | "checks-unavailable"
  | "checks-incomplete"
  | "checks-missing"
  | "checks-nonterminal"
  | "checks-failing"
  | "checks-not-successful"
  | "isolation-unavailable"
  | "high-risk-paths"
  | "issue-link-missing-close-reference"
  | "issue-link-conflict"
  | "issue-link-ambiguous"
  | "issue-metadata-unavailable"
  | "issue-events-incomplete"
  | "issue-lifecycle-invalid"
  | "issue-not-in-review"
  | "issue-ready-provenance-missing"
  | "issue-ready-actor-untrusted";

export interface PrMergeReadinessReason {
  code: PrMergeReadinessReasonCode;
  impact: PrMergeReadinessImpact;
  message: string;
}

export interface PrMergeReadinessIssueEvidence {
  number: number;
  lifecycleLabels: LifecycleLabel[];
  lifecycleState?: LifecycleLabel;
  validLifecycleState: boolean;
  readyEvent?: LabelEvent;
  readyActorTrusted?: boolean;
  eventsIncomplete: boolean;
}

export interface PrMergeReadinessInput {
  inspection: PrInspection;
  prState?: string;
  metadataConfirmation:
    { state: "stable" } | { state: "changed" } | { state: "unavailable"; detail: string };
  actions: { available: true; snapshot: PrWatchSnapshot } | { available: false; detail: string };
  isolation: {
    required: boolean;
    available: boolean;
    provider: IsolationConfig["provider"];
    detail: string;
    state?: IsolationProbeState;
  };
  linkage: {
    branchIssue?: number;
    closingIssues: number[];
    issue?: PrMergeReadinessIssueEvidence;
    loadError?: string;
  };
  riskLabel: string;
}

export interface PrMergeReadinessAssessment {
  number: number;
  headSha: string;
  baseSha: string;
  status: PrMergeReadinessStatus;
  reasons: PrMergeReadinessReason[];
  evidence: {
    approval: {
      requiredExceptions: PrInspection["approval"]["requiredExceptions"];
      approved: boolean;
      headBaseMismatch: boolean;
    };
    checks:
      | {
          available: true;
          status: PrWatchStatus;
          conclusion: PrWatchCheckConclusion | null;
          total: number;
          incomplete: boolean;
        }
      | { available: false; detail: string };
    isolation: {
      required: boolean;
      available: boolean;
      provider: IsolationConfig["provider"];
      detail: string;
      state?: IsolationProbeState;
    };
    risk: {
      label: string;
      relevant: boolean;
      configuredMatches: number;
      executionSensitiveMatches: number;
    };
    lifecycle: {
      visible: boolean;
      branchIssue?: number;
      closingIssues: number[];
      issue?: number;
      lifecycleState?: LifecycleLabel;
    };
  };
}

function reason(
  code: PrMergeReadinessReasonCode,
  impact: PrMergeReadinessImpact,
  message: string,
): PrMergeReadinessReason {
  return { code, impact, message: sanitizeProcessOutput(message, 500) };
}

function uniquePositiveIntegers(values: number[]): number[] {
  return [...new Set(values.filter((value) => Number.isSafeInteger(value) && value > 0))];
}

function hardCheckFailure(conclusion: PrWatchCheckConclusion | null): boolean {
  return (
    conclusion === "failure" ||
    conclusion === "cancelled" ||
    conclusion === "timed_out" ||
    conclusion === "action_required" ||
    conclusion === "startup_failure" ||
    conclusion === "stale"
  );
}

function candidateIssue(linkage: PrMergeReadinessInput["linkage"]): number | undefined {
  const closing = uniquePositiveIntegers(linkage.closingIssues);
  if (linkage.branchIssue !== undefined) {
    if (closing.length === 0) return linkage.branchIssue;
    if (closing.length === 1 && closing[0] === linkage.branchIssue) return linkage.branchIssue;
    return undefined;
  }
  return closing.length === 1 ? closing[0] : undefined;
}

interface CheckAssessment {
  evidence: PrMergeReadinessAssessment["evidence"]["checks"];
  reasons: PrMergeReadinessReason[];
}

function assessChecks(actions: PrMergeReadinessInput["actions"]): CheckAssessment {
  const reasons: PrMergeReadinessReason[] = [];
  if (!actions.available) {
    reasons.push(
      reason(
        "checks-unavailable",
        "indeterminate",
        `GitHub Actions metadata is unavailable: ${sanitizeProcessOutput(actions.detail, 500)}`,
      ),
    );
    return {
      reasons,
      evidence: {
        available: false,
        detail: sanitizeProcessOutput(actions.detail, 500),
      },
    };
  }

  const outcome = summarizePrWatchChecks(actions.snapshot, 0, false);
  const evidence: PrMergeReadinessAssessment["evidence"]["checks"] = {
    available: true,
    status: outcome.status,
    conclusion: outcome.conclusion,
    total: actions.snapshot.checks.length,
    incomplete: actions.snapshot.checksIncomplete,
  };
  if (actions.snapshot.checksIncomplete) {
    reasons.push(
      reason(
        "checks-incomplete",
        "indeterminate",
        "GitHub Actions check pagination is incomplete, so successful-looking checks cannot prove the head state",
      ),
    );
  }
  if (outcome.status === "missing") {
    reasons.push(
      reason(
        "checks-missing",
        "indeterminate",
        "no GitHub Actions checks are visible for the exact PR head SHA",
      ),
    );
  } else if (outcome.status !== "completed") {
    reasons.push(
      reason(
        "checks-nonterminal",
        "indeterminate",
        `GitHub Actions checks are not terminal (current state: ${outcome.status})`,
      ),
    );
  } else if (hardCheckFailure(outcome.conclusion)) {
    reasons.push(
      reason(
        "checks-failing",
        "blocker",
        `GitHub Actions checks ended with conclusion '${outcome.conclusion}' for the exact PR head SHA`,
      ),
    );
  } else if (outcome.conclusion !== "success") {
    reasons.push(
      reason(
        "checks-not-successful",
        "indeterminate",
        `GitHub Actions checks do not provide successful verification evidence (conclusion: ${outcome.conclusion ?? "none"})`,
      ),
    );
  }
  return { evidence, reasons };
}

interface LifecycleAssessment {
  reasons: PrMergeReadinessReason[];
  closingIssues: number[];
  lifecycleVisible: boolean;
  linkedIssue?: number;
}

function assessLifecycleLinkage(linkage: PrMergeReadinessInput["linkage"]): LifecycleAssessment {
  const reasons: PrMergeReadinessReason[] = [];
  const closingIssues = uniquePositiveIntegers(linkage.closingIssues);
  const lifecycleVisible = linkage.branchIssue !== undefined || closingIssues.length > 0;
  let linkedIssue: number | undefined;
  if (linkage.branchIssue !== undefined && closingIssues.length === 0) {
    linkedIssue = linkage.branchIssue;
    reasons.push(
      reason(
        "issue-link-missing-close-reference",
        "blocker",
        `the factory branch names issue #${linkage.branchIssue}, but the PR body has no same-repository closing reference to it`,
      ),
    );
  } else if (
    linkage.branchIssue !== undefined &&
    closingIssues.length === 1 &&
    closingIssues[0] !== linkage.branchIssue
  ) {
    reasons.push(
      reason(
        "issue-link-conflict",
        "blocker",
        `the factory branch names issue #${linkage.branchIssue}, but the PR closing reference names issue #${closingIssues[0]}`,
      ),
    );
  } else if (closingIssues.length > 1) {
    reasons.push(
      reason(
        "issue-link-ambiguous",
        "indeterminate",
        `multiple closing issues are visible (${closingIssues.map((item) => `#${item}`).join(", ")}), so lifecycle linkage is ambiguous`,
      ),
    );
  } else {
    linkedIssue = candidateIssue(linkage);
  }

  if (linkedIssue !== undefined && linkage.issue?.number === linkedIssue) {
    const issue = linkage.issue;
    if (!issue.validLifecycleState) {
      reasons.push(
        reason(
          "issue-lifecycle-invalid",
          "blocker",
          `linked issue #${linkedIssue} does not have exactly one factory lifecycle label`,
        ),
      );
    } else if (issue.lifecycleState !== "factory:in-review") {
      reasons.push(
        reason(
          "issue-not-in-review",
          "blocker",
          `linked issue #${linkedIssue} is in '${issue.lifecycleState ?? "no lifecycle state"}', not factory:in-review`,
        ),
      );
    }
    if (issue.eventsIncomplete) {
      reasons.push(
        reason(
          "issue-events-incomplete",
          "indeterminate",
          `linked issue #${linkedIssue} event history is incomplete, so ready provenance cannot be proven`,
        ),
      );
    }
    if (!issue.eventsIncomplete) {
      if (!issue.readyEvent) {
        reasons.push(
          reason(
            "issue-ready-provenance-missing",
            "blocker",
            `linked issue #${linkedIssue} has no recorded factory:ready labeling event`,
          ),
        );
      } else if (issue.readyActorTrusted === false) {
        reasons.push(
          reason(
            "issue-ready-actor-untrusted",
            "blocker",
            `linked issue #${linkedIssue} ready actor is not trusted by the repository lifecycle policy`,
          ),
        );
      }
    }
  } else if (linkedIssue !== undefined) {
    reasons.push(
      reason(
        "issue-metadata-unavailable",
        "indeterminate",
        `linked issue #${linkedIssue} metadata is unavailable${linkage.loadError ? `: ${linkage.loadError}` : ""}`,
      ),
    );
  }

  return {
    reasons,
    closingIssues,
    lifecycleVisible,
    ...(linkedIssue !== undefined ? { linkedIssue } : {}),
  };
}

export function assessPrMergeReadiness(input: PrMergeReadinessInput): PrMergeReadinessAssessment {
  const { inspection } = input;
  const reasons: PrMergeReadinessReason[] = [];

  if (inspection.merged || input.prState?.toLowerCase() === "closed") {
    reasons.push(
      reason(
        "pr-not-open",
        "blocker",
        inspection.merged
          ? "the pull request is already merged"
          : "the pull request is closed without being merged",
      ),
    );
  }

  if (input.metadataConfirmation.state === "changed") {
    reasons.push(
      reason(
        "pr-metadata-changed",
        "indeterminate",
        "PR metadata changed while evidence was being collected; rerun the command for the new exact head instead of trusting mixed evidence",
      ),
    );
  } else if (input.metadataConfirmation.state === "unavailable") {
    reasons.push(
      reason(
        "pr-metadata-unavailable",
        "indeterminate",
        `the pinned PR metadata could not be confirmed after evidence collection: ${input.metadataConfirmation.detail}`,
      ),
    );
  }

  if (inspection.filesIncomplete) {
    reasons.push(
      reason(
        "files-incomplete",
        "indeterminate",
        "changed-file metadata is incomplete, so control-plane and risk classification cannot be proven complete",
      ),
    );
  }

  if (inspection.approval.requiredExceptions.length > 0 && !inspection.approval.approved) {
    if (inspection.approval.headBaseMismatch) {
      reasons.push(
        reason(
          "approval-head-base-mismatch",
          "blocker",
          "a local approval artifact exists for this pull request, but it is bound to a different head or base commit",
        ),
      );
    } else {
      reasons.push(
        reason(
          "approval-missing",
          "blocker",
          `missing local approval for required exception(s): ${inspection.approval.requiredExceptions.join(", ")}`,
        ),
      );
    }
  }

  const checkAssessment = assessChecks(input.actions);
  reasons.push(...checkAssessment.reasons);

  if (
    input.isolation.provider === "none" ||
    (input.isolation.required && !input.isolation.available)
  ) {
    reasons.push(
      reason(
        "isolation-unavailable",
        "indeterminate",
        input.isolation.provider === "none"
          ? "isolation.provider is none, so isolated dynamic PR verification evidence is unavailable"
          : `isolation required for dynamic PR verification is unavailable: ${input.isolation.detail}`,
      ),
    );
  }

  if (input.inspection.risk.effectiveHighRisk) {
    reasons.push(
      reason(
        "high-risk-paths",
        "warning",
        `${input.riskLabel} is relevant to the changed paths; this requires explicit human risk review but is not by itself a factory-visible blocker`,
      ),
    );
  }

  const lifecycleAssessment = assessLifecycleLinkage(input.linkage);
  reasons.push(...lifecycleAssessment.reasons);
  const { closingIssues, lifecycleVisible, linkedIssue } = lifecycleAssessment;

  const status: PrMergeReadinessStatus =
    input.metadataConfirmation.state !== "stable"
      ? "indeterminate"
      : reasons.some((item) => item.impact === "blocker")
        ? "blocked"
        : reasons.some((item) => item.impact === "indeterminate")
          ? "indeterminate"
          : "ready";

  return {
    number: inspection.number,
    headSha: inspection.headRefOid,
    baseSha: inspection.baseRefOid,
    status,
    reasons,
    evidence: {
      approval: {
        requiredExceptions: inspection.approval.requiredExceptions,
        approved: inspection.approval.approved,
        headBaseMismatch: inspection.approval.headBaseMismatch === true,
      },
      checks: checkAssessment.evidence,
      isolation: {
        required: input.isolation.required,
        available: input.isolation.available,
        provider: input.isolation.provider,
        detail: sanitizeProcessOutput(input.isolation.detail, 500),
        ...(input.isolation.state ? { state: input.isolation.state } : {}),
      },
      risk: {
        label: input.riskLabel,
        relevant: inspection.risk.effectiveHighRisk,
        configuredMatches: inspection.risk.matches.length,
        executionSensitiveMatches: inspection.risk.executionSensitive.length,
      },
      lifecycle: {
        visible: lifecycleVisible,
        ...(input.linkage.branchIssue !== undefined
          ? { branchIssue: input.linkage.branchIssue }
          : {}),
        closingIssues,
        ...(linkedIssue !== undefined ? { issue: linkedIssue } : {}),
        ...(linkedIssue !== undefined &&
        input.linkage.issue?.number === linkedIssue &&
        input.linkage.issue.lifecycleState
          ? { lifecycleState: input.linkage.issue.lifecycleState }
          : {}),
      },
    },
  };
}

function sameNumbers(left: number[] | undefined, right: number[] | undefined): boolean {
  const leftValues = left ?? [];
  const rightValues = right ?? [];
  return (
    leftValues.length === rightValues.length &&
    leftValues.every((value, index) => value === rightValues[index])
  );
}

function samePinnedPrMetadata(
  initial: PrMetadata,
  confirmation: ReturnType<typeof fetchPrHeadMetadata>,
): boolean {
  return (
    initial.headRefName === confirmation.headRefName &&
    initial.headRefOid === confirmation.headRefOid &&
    initial.baseRefName === confirmation.baseRefName &&
    initial.baseRefOid === confirmation.baseRefOid &&
    initial.state === confirmation.state &&
    initial.merged === confirmation.merged &&
    initial.mergedAt === confirmation.mergedAt &&
    initial.authorLogin === confirmation.authorLogin &&
    initial.changedFiles === confirmation.changedFiles &&
    sameNumbers(initial.closingIssues, confirmation.closingIssues)
  );
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads the current read-only evidence snapshot for merge readiness. This
 * deliberately samples Actions once instead of waiting like `pr watch`; the
 * output remains pinned to the PR head SHA read at the start.
 */
export function loadPrMergeReadiness(
  primaryRoot: string,
  prNumber: number,
  config: FactoryConfig,
): PrMergeReadinessAssessment {
  const metadata = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  const inspection = inspectPrMetadata(primaryRoot, metadata, config);

  let actions: PrMergeReadinessInput["actions"];
  try {
    actions = {
      available: true,
      snapshot: fetchPrActionsSnapshot(primaryRoot, config.provider.remote, metadata.headRefOid),
    };
  } catch (error) {
    actions = { available: false, detail: errorDetail(error) };
  }

  const isolationRequired = config.security.prExecutionMode === "isolated";
  let isolationProbe: IsolationProviderProbe | undefined;
  if (isolationRequired) isolationProbe = probeIsolationProvider(config, primaryRoot);

  const branchIssue = issueNumberFromBranch(metadata.headRefName);
  const linkage: PrMergeReadinessInput["linkage"] = {
    ...(branchIssue !== undefined ? { branchIssue } : {}),
    closingIssues: metadata.closingIssues ?? [],
  };
  const candidate = candidateIssue(linkage);
  if (candidate !== undefined) {
    try {
      const issueMetadata = fetchIssueMetadata(primaryRoot, candidate, config.provider.remote);
      const events = fetchIssueLabelEvents(primaryRoot, candidate, config.provider.remote);
      const issueInspection = inspectIssueLifecycle(
        config,
        issueMetadata,
        events.events,
        events.incomplete,
      );
      linkage.issue = {
        number: candidate,
        lifecycleLabels: issueInspection.lifecycleLabels,
        ...(issueInspection.lifecycleState
          ? { lifecycleState: issueInspection.lifecycleState }
          : {}),
        validLifecycleState: issueInspection.validLifecycleState,
        ...(issueInspection.readyEvent ? { readyEvent: issueInspection.readyEvent } : {}),
        ...(issueInspection.readyActorTrusted !== undefined
          ? { readyActorTrusted: issueInspection.readyActorTrusted }
          : {}),
        eventsIncomplete: events.incomplete,
      };
    } catch (error) {
      linkage.loadError = errorDetail(error);
    }
  }

  let metadataConfirmation: PrMergeReadinessInput["metadataConfirmation"];
  try {
    const confirmation = fetchPrHeadMetadata(primaryRoot, prNumber, config.provider.remote);
    metadataConfirmation = samePinnedPrMetadata(metadata, confirmation)
      ? { state: "stable" }
      : { state: "changed" };
  } catch (error) {
    metadataConfirmation = { state: "unavailable", detail: errorDetail(error) };
  }

  return assessPrMergeReadiness({
    inspection,
    ...(metadata.state ? { prState: metadata.state } : {}),
    metadataConfirmation,
    actions,
    isolation: isolationRequired
      ? {
          required: true,
          available: isolationProbe?.ok === true,
          provider: config.isolation.provider,
          detail:
            isolationProbe?.detail ??
            "isolation provider could not be probed; dynamic verification availability is unknown",
          ...(isolationProbe?.state ? { state: isolationProbe.state } : {}),
        }
      : {
          required: false,
          available: config.isolation.provider !== "none",
          provider: config.isolation.provider,
          detail:
            config.isolation.provider === "none"
              ? "isolation.provider is none; dynamic PR verification cannot produce isolated evidence"
              : "security.prExecutionMode is host, so isolation is not required by repository policy",
        },
    linkage,
    riskLabel: config.risk.label,
  });
}
