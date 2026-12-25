import type { FactoryConfig, IsolationConfig } from "./config.js";
import { fetchIssueComments } from "./issue-comments.js";
import type { IssueReadyBindingStatus } from "./issue-ready-binding.js";
import {
  probeIsolationProvider,
  type IsolationProviderProbe,
  type IsolationProbeState,
} from "./isolation.js";
import {
  fetchIssueLabelEvents,
  fetchIssueMetadata,
  inspectIssueLifecycle,
  type IssueMetadata,
  type LabelEvent,
  type LifecycleLabel,
} from "./lifecycle.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import {
  mergeReadinessGuidance,
  PR_MERGE_READINESS_EVIDENCE_DOMAIN_NOTE,
  type PrMergeReadinessGuidance,
} from "./pr-merge-readiness-guidance.js";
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
  | "review-evidence-missing"
  | "review-evidence-stale"
  | "checks-unavailable"
  | "checks-incomplete"
  | "required-checks-incomplete"
  | "required-checks-uninspectable"
  | "required-checks-missing"
  | "required-checks-nonterminal"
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
  | "issue-evidence-generation-changed"
  | "issue-evidence-generation-unconfirmed"
  | "issue-events-incomplete"
  | "issue-lifecycle-invalid"
  | "issue-not-in-review"
  | "issue-ready-provenance-missing"
  | "issue-ready-binding-missing"
  | "issue-ready-binding-invalid"
  | "issue-ready-binding-unproven";

export interface PrMergeReadinessReason {
  code: PrMergeReadinessReasonCode;
  impact: PrMergeReadinessImpact;
  message: string;
  guidance: PrMergeReadinessGuidance;
}

export type PrMergeReadinessIssueEvidenceConfirmation =
  { state: "stable" } | { state: "changed" } | { state: "unconfirmed"; detail: string };

export interface PrMergeReadinessIssueEvidence {
  number: number;
  lifecycleLabels: LifecycleLabel[];
  lifecycleState?: LifecycleLabel;
  validLifecycleState: boolean;
  readyEvent?: LabelEvent;
  readySpecBinding?: IssueReadyBindingStatus;
  eventsIncomplete: boolean;
  confirmation: PrMergeReadinessIssueEvidenceConfirmation;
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
  evidenceDomainNote: string;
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
          requiredTotal: number;
          requiredIncomplete: boolean;
        }
      | { available: false; detail: string };
    review: {
      required: boolean;
      status: PrInspection["review"]["status"];
      warning: boolean;
      featureStatus: PrInspection["review"]["feature"]["status"];
      integrationRequired: boolean;
      integrationStatus: PrInspection["review"]["integration"]["status"];
    };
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
      readySpecBindingState?: IssueReadyBindingStatus["state"];
      issueEvidenceConfirmation?: PrMergeReadinessIssueEvidenceConfirmation["state"];
    };
  };
}

function reason(
  code: PrMergeReadinessReasonCode,
  impact: PrMergeReadinessImpact,
  message: string,
): PrMergeReadinessReason {
  return {
    code,
    impact,
    message: sanitizeProcessOutput(message, 500),
    guidance: mergeReadinessGuidance(code),
  };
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
  const actionsOnlyOutcome = summarizePrWatchChecks(
    {
      checks: actions.snapshot.checks,
      checksIncomplete: actions.snapshot.checksIncomplete,
      requiredChecks: [],
      requiredChecksIncomplete: false,
    },
    0,
    false,
  );
  const requiredChecks = actions.snapshot.requiredChecks ?? [];
  const requiredIncomplete = actions.snapshot.requiredChecksIncomplete === true;
  const evidence: PrMergeReadinessAssessment["evidence"]["checks"] = {
    available: true,
    status: outcome.status,
    conclusion: outcome.conclusion,
    total: actions.snapshot.checks.length,
    incomplete: actions.snapshot.checksIncomplete,
    requiredTotal: requiredChecks.length,
    requiredIncomplete,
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
  if (requiredIncomplete) {
    reasons.push(
      reason(
        "required-checks-incomplete",
        "indeterminate",
        "required-check ruleset or branch-protection metadata is incomplete, so required verification coverage cannot be proven",
      ),
    );
  }
  const uninspectableRequired = requiredChecks.filter(
    (check) => check.provider !== "github-actions" || !check.providerInspectable,
  );
  if (uninspectableRequired.length > 0) {
    reasons.push(
      reason(
        "required-checks-uninspectable",
        "indeterminate",
        `${uninspectableRequired.length} required check(s) are external or otherwise not inspectable as same-head GitHub Actions evidence`,
      ),
    );
  }
  const missingRequired = requiredChecks.filter((check) => check.status === "missing");
  if (missingRequired.length > 0) {
    reasons.push(
      reason(
        "required-checks-missing",
        "indeterminate",
        `${missingRequired.length} required check(s) have no same-head check evidence`,
      ),
    );
  }
  const nonterminalRequired = requiredChecks.filter(
    (check) => check.status !== "completed" && check.status !== "missing",
  );
  if (nonterminalRequired.length > 0) {
    reasons.push(
      reason(
        "required-checks-nonterminal",
        "indeterminate",
        `${nonterminalRequired.length} required check(s) are not terminal`,
      ),
    );
  }

  if (actionsOnlyOutcome.status === "missing") {
    reasons.push(
      reason(
        "checks-missing",
        "indeterminate",
        "no GitHub Actions checks are visible for the exact PR head SHA",
      ),
    );
  } else if (actionsOnlyOutcome.status !== "completed") {
    reasons.push(
      reason(
        "checks-nonterminal",
        "indeterminate",
        `GitHub Actions checks are not terminal (current state: ${actionsOnlyOutcome.status})`,
      ),
    );
  } else {
    const failingConclusion = hardCheckFailure(actionsOnlyOutcome.conclusion)
      ? actionsOnlyOutcome.conclusion
      : outcome.status === "completed" && hardCheckFailure(outcome.conclusion)
        ? outcome.conclusion
        : null;
    if (failingConclusion) {
      reasons.push(
        reason(
          "checks-failing",
          "blocker",
          `GitHub Actions checks ended with conclusion '${failingConclusion}' for the exact PR head SHA`,
        ),
      );
    } else if (
      actionsOnlyOutcome.conclusion !== "success" ||
      (outcome.status === "completed" && outcome.conclusion !== "success")
    ) {
      reasons.push(
        reason(
          "checks-not-successful",
          "indeterminate",
          `GitHub Actions checks do not provide successful verification evidence (conclusion: ${outcome.status === "completed" ? (outcome.conclusion ?? "none") : "nonterminal"})`,
        ),
      );
    }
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
    if (issue.confirmation.state === "changed") {
      reasons.push(
        reason(
          "issue-evidence-generation-changed",
          "indeterminate",
          `linked issue #${linkedIssue} mutable evidence changed while it was being collected; rerun the command instead of trusting mixed lifecycle evidence`,
        ),
      );
    } else if (issue.confirmation.state === "unconfirmed") {
      reasons.push(
        reason(
          "issue-evidence-generation-unconfirmed",
          "indeterminate",
          `linked issue #${linkedIssue} mutable evidence generation could not be confirmed after collection: ${issue.confirmation.detail}`,
        ),
      );
    }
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
      } else if (!issue.readySpecBinding) {
        reasons.push(
          reason(
            "issue-ready-binding-unproven",
            "indeterminate",
            `linked issue #${linkedIssue} ready specification binding state is unavailable`,
          ),
        );
      } else if (issue.readySpecBinding.state !== "matched") {
        if (issue.readySpecBinding.state === "unproven") {
          reasons.push(
            reason(
              "issue-ready-binding-unproven",
              "indeterminate",
              `linked issue #${linkedIssue} ready specification binding cannot be proven`,
            ),
          );
        } else if (issue.readySpecBinding.state === "missing") {
          reasons.push(
            reason(
              "issue-ready-binding-missing",
              "blocker",
              `linked issue #${linkedIssue} has no current specification digest binding for its ready approval`,
            ),
          );
        } else {
          reasons.push(
            reason(
              "issue-ready-binding-invalid",
              "blocker",
              `linked issue #${linkedIssue} ready specification binding is ${issue.readySpecBinding.state}`,
            ),
          );
        }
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

  if (inspection.review.required && inspection.review.status !== "fresh") {
    const missing = inspection.review.status === "missing";
    const scopeDetail = [
      `feature review ${inspection.review.feature.status}`,
      inspection.review.integration.required
        ? `integration review ${inspection.review.integration.status}`
        : "integration review not required",
    ].join("; ");
    reasons.push(
      reason(
        missing ? "review-evidence-missing" : "review-evidence-stale",
        "indeterminate",
        missing
          ? `required independent-review evidence is missing for the exact PR head and merge-base (${scopeDetail})`
          : `required independent-review evidence is stale for the exact PR head or merge-base (${scopeDetail})`,
      ),
    );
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
    evidenceDomainNote: PR_MERGE_READINESS_EVIDENCE_DOMAIN_NOTE,
    reasons,
    evidence: {
      approval: {
        requiredExceptions: inspection.approval.requiredExceptions,
        approved: inspection.approval.approved,
        headBaseMismatch: inspection.approval.headBaseMismatch === true,
      },
      checks: checkAssessment.evidence,
      review: {
        required: inspection.review.required,
        status: inspection.review.status,
        warning: inspection.review.warning,
        featureStatus: inspection.review.feature.status,
        integrationRequired: inspection.review.integration.required,
        integrationStatus: inspection.review.integration.status,
      },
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
        ...(linkedIssue !== undefined &&
        input.linkage.issue?.number === linkedIssue &&
        input.linkage.issue.readySpecBinding
          ? { readySpecBindingState: input.linkage.issue.readySpecBinding.state }
          : {}),
        ...(linkedIssue !== undefined && input.linkage.issue?.number === linkedIssue
          ? { issueEvidenceConfirmation: input.linkage.issue.confirmation.state }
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

function sameIssueEvidenceGeneration(initial: IssueMetadata, confirmation: IssueMetadata): boolean {
  const initialLabels = [...initial.labels].sort();
  const confirmationLabels = [...confirmation.labels].sort();
  return (
    initial.title === confirmation.title &&
    (initial.body ?? "") === (confirmation.body ?? "") &&
    initial.updatedAt !== undefined &&
    confirmation.updatedAt !== undefined &&
    initial.updatedAt === confirmation.updatedAt &&
    initialLabels.length === confirmationLabels.length &&
    initialLabels.every((label, index) => label === confirmationLabels[index])
  );
}

function confirmIssueEvidenceGeneration(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
  initial: IssueMetadata,
): PrMergeReadinessIssueEvidenceConfirmation {
  try {
    const confirmation = fetchIssueMetadata(primaryRoot, issueNumber, remote);
    if (!initial.updatedAt || !confirmation.updatedAt) {
      return {
        state: "unconfirmed",
        detail: "the issue metadata response does not expose a usable updatedAt generation",
      };
    }
    return sameIssueEvidenceGeneration(initial, confirmation)
      ? { state: "stable" }
      : { state: "changed" };
  } catch (error) {
    return { state: "unconfirmed", detail: errorDetail(error) };
  }
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads the current read-only evidence report for merge readiness. This
 * deliberately samples Actions once instead of waiting like `pr watch`; the
 * output remains pinned to the PR head SHA read at the start and is not an
 * atomic cross-system snapshot.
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
      snapshot: fetchPrActionsSnapshot(
        primaryRoot,
        config.provider.remote,
        metadata.headRefOid,
        metadata.baseRefName,
      ),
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
      const comments = fetchIssueComments(primaryRoot, candidate, config.provider.remote);
      const issueInspection = inspectIssueLifecycle(
        config,
        issueMetadata,
        events.events,
        events.incomplete,
        comments.comments,
        comments.incomplete,
      );
      const confirmation = confirmIssueEvidenceGeneration(
        primaryRoot,
        candidate,
        config.provider.remote,
        issueMetadata,
      );
      linkage.issue = {
        number: candidate,
        lifecycleLabels: issueInspection.lifecycleLabels,
        ...(issueInspection.lifecycleState
          ? { lifecycleState: issueInspection.lifecycleState }
          : {}),
        validLifecycleState: issueInspection.validLifecycleState,
        ...(issueInspection.readyEvent ? { readyEvent: issueInspection.readyEvent } : {}),
        ...(issueInspection.readySpecBinding
          ? { readySpecBinding: issueInspection.readySpecBinding }
          : {}),
        eventsIncomplete: events.incomplete,
        confirmation,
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
