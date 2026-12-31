export type PrMergeReadinessImpact = "blocker" | "indeterminate" | "warning";

export type PrMergeReadinessReasonCategory =
  | "approval"
  | "checks"
  | "isolation"
  | "issue-evidence"
  | "issue-linkage"
  | "pull-request"
  | "review"
  | "risk";

export interface PrMergeReadinessReasonContractEntry {
  code: string;
  impact: PrMergeReadinessImpact;
  category: PrMergeReadinessReasonCategory;
}

export const PR_MERGE_READINESS_REASON_CONTRACT = [
  { code: "approval-head-base-mismatch", impact: "blocker", category: "approval" },
  { code: "approval-missing", impact: "blocker", category: "approval" },
  { code: "checks-failing", impact: "blocker", category: "checks" },
  { code: "checks-incomplete", impact: "indeterminate", category: "checks" },
  { code: "checks-missing", impact: "indeterminate", category: "checks" },
  { code: "checks-nonterminal", impact: "indeterminate", category: "checks" },
  { code: "checks-not-successful", impact: "indeterminate", category: "checks" },
  { code: "checks-unavailable", impact: "indeterminate", category: "checks" },
  { code: "files-incomplete", impact: "indeterminate", category: "pull-request" },
  { code: "high-risk-paths", impact: "warning", category: "risk" },
  { code: "isolation-unavailable", impact: "indeterminate", category: "isolation" },
  { code: "issue-events-incomplete", impact: "indeterminate", category: "issue-evidence" },
  {
    code: "issue-evidence-generation-changed",
    impact: "indeterminate",
    category: "issue-evidence",
  },
  {
    code: "issue-evidence-generation-unconfirmed",
    impact: "indeterminate",
    category: "issue-evidence",
  },
  { code: "issue-lifecycle-invalid", impact: "blocker", category: "issue-evidence" },
  { code: "issue-link-ambiguous", impact: "indeterminate", category: "issue-linkage" },
  { code: "issue-link-conflict", impact: "blocker", category: "issue-linkage" },
  {
    code: "issue-link-missing-close-reference",
    impact: "blocker",
    category: "issue-linkage",
  },
  { code: "issue-metadata-unavailable", impact: "indeterminate", category: "issue-evidence" },
  { code: "issue-not-in-review", impact: "blocker", category: "issue-evidence" },
  { code: "issue-ready-binding-invalid", impact: "blocker", category: "issue-evidence" },
  { code: "issue-ready-binding-missing", impact: "blocker", category: "issue-evidence" },
  { code: "issue-ready-binding-unproven", impact: "indeterminate", category: "issue-evidence" },
  { code: "issue-ready-provenance-missing", impact: "blocker", category: "issue-evidence" },
  { code: "pr-metadata-changed", impact: "indeterminate", category: "pull-request" },
  { code: "pr-metadata-unavailable", impact: "indeterminate", category: "pull-request" },
  { code: "pr-not-open", impact: "blocker", category: "pull-request" },
  { code: "required-checks-incomplete", impact: "indeterminate", category: "checks" },
  { code: "required-checks-missing", impact: "indeterminate", category: "checks" },
  { code: "required-checks-nonterminal", impact: "indeterminate", category: "checks" },
  { code: "required-checks-uninspectable", impact: "indeterminate", category: "checks" },
  { code: "review-blocking-findings", impact: "blocker", category: "review" },
  { code: "review-evidence-missing", impact: "indeterminate", category: "review" },
  { code: "review-evidence-stale", impact: "indeterminate", category: "review" },
] as const satisfies readonly PrMergeReadinessReasonContractEntry[];

export type PrMergeReadinessReasonCode =
  (typeof PR_MERGE_READINESS_REASON_CONTRACT)[number]["code"];

const REASON_METADATA = new Map(
  PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => [entry.code, entry] as const),
);

export function prMergeReadinessReasonMetadata(code: PrMergeReadinessReasonCode): {
  code: PrMergeReadinessReasonCode;
  impact: PrMergeReadinessImpact;
  category: PrMergeReadinessReasonCategory;
} {
  return REASON_METADATA.get(code)!;
}
