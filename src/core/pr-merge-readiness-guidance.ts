import type { PrMergeReadinessReasonCode } from "./pr-merge-readiness-contract.js";

export type PrMergeReadinessGuidanceKind = "human-decision" | "incomplete-evidence" | "diagnostic";

export interface PrMergeReadinessGuidance {
  kind: PrMergeReadinessGuidanceKind;
  summary: string;
  nextAction: string;
}

export const PR_MERGE_READINESS_EVIDENCE_DOMAIN_NOTE =
  "GitHub mergeability/check status and factory-visible readiness are separate; neither replaces human review. This is a bounded point-in-time evidence report, not an atomic cross-system snapshot.";

export const PR_MERGE_READINESS_GUIDANCE = {
  "pr-not-open": {
    kind: "diagnostic",
    summary: "The pull request is no longer an open merge candidate.",
    nextAction:
      "Do not use this snapshot to reopen, merge, or mutate anything. Select an open pull request if the work still needs operator review.",
  },
  "pr-metadata-changed": {
    kind: "incomplete-evidence",
    summary:
      "The pull request changed while evidence was collected, so the output may describe mixed generations.",
    nextAction:
      "Rerun the read-only merge-readiness command after the head and base are stable; do not act on the mixed snapshot.",
  },
  "pr-metadata-unavailable": {
    kind: "incomplete-evidence",
    summary: "The pinned pull-request metadata could not be confirmed after collection.",
    nextAction:
      "Investigate the GitHub metadata read failure and rerun the read-only command; do not treat unconfirmed evidence as current.",
  },
  "files-incomplete": {
    kind: "incomplete-evidence",
    summary:
      "Changed-file evidence is incomplete, so control-plane and risk classification may be incomplete.",
    nextAction:
      "Rerun the read-only command when file metadata is available. If it remains incomplete, inspect the GitHub API failure before relying on the result.",
  },
  "approval-missing": {
    kind: "human-decision",
    summary:
      "The pull request requires a local exception approval that no human operator has recorded for the exact commits.",
    nextAction:
      "A human operator must review the exact diff and required exception, then may use the repository-prefixed equivalent of `sfactory pr approve <pr-number>` only if they accept the risk; approval is not merge authorization.",
  },
  "approval-head-base-mismatch": {
    kind: "human-decision",
    summary: "An existing local approval is bound to different head or base commits.",
    nextAction:
      "A human operator must re-review the current exact diff and renew approval through the documented `pr approve` workflow if still acceptable; never edit, copy, or fabricate approval artifacts.",
  },
  "review-evidence-missing": {
    kind: "incomplete-evidence",
    summary:
      "Required independent-review workflow evidence is absent for the exact head and merge-base.",
    nextAction:
      "Run the independent factory-review workflow for the current fixed point, address actionable findings, and record the final outcome with the documented `pr record-review` command; self-written evidence is not independent approval.",
  },
  "review-evidence-stale": {
    kind: "incomplete-evidence",
    summary:
      "Required independent-review workflow evidence no longer matches the exact head or merge-base.",
    nextAction:
      "Rerun the independent factory-review workflow for the current fixed point, address actionable findings, and record fresh evidence with `pr record-review`; stale evidence is not approval or merge eligibility.",
  },
  "review-blocking-findings": {
    kind: "diagnostic",
    summary:
      "Fresh independent-review evidence records unresolved critical or high severity findings.",
    nextAction:
      "Address the unresolved critical/high findings on the reviewed head, rerun the independent factory-review workflow, and record fresh evidence with `pr record-review`; review evidence is never approval or merge eligibility and medium/low findings alone do not block.",
  },
  "checks-unavailable": {
    kind: "incomplete-evidence",
    summary: "GitHub Actions evidence could not be read for the exact pull-request head.",
    nextAction:
      "Investigate the metadata failure and rerun the read-only command later; do not substitute server-side mergeability or an unchecked green state for missing evidence.",
  },
  "checks-incomplete": {
    kind: "incomplete-evidence",
    summary: "GitHub Actions pagination is incomplete, so visible checks cannot prove coverage.",
    nextAction:
      "Rerun the read-only command when complete check metadata is available; do not infer success from a partial page of checks.",
  },
  "required-checks-incomplete": {
    kind: "incomplete-evidence",
    summary: "Required-check ruleset or branch-protection metadata is incomplete.",
    nextAction:
      "Rerun the read-only command when required-check metadata is available, or have a human operator inspect repository settings directly; local output cannot prove external enforcement.",
  },
  "required-checks-uninspectable": {
    kind: "incomplete-evidence",
    summary:
      "At least one required check is external or cannot be inspected as same-head GitHub Actions evidence.",
    nextAction:
      "A human operator should inspect the external required-check system before relying on readiness; do not treat an uninspectable requirement as successful factory evidence.",
  },
  "required-checks-missing": {
    kind: "incomplete-evidence",
    summary: "At least one required check has no evidence for the exact pull-request head.",
    nextAction:
      "Wait for the required check to appear or investigate why it did not run, then rerun the read-only command; do not rerun or mutate checks merely to force a green snapshot.",
  },
  "required-checks-nonterminal": {
    kind: "incomplete-evidence",
    summary: "At least one required check is still active or otherwise non-terminal.",
    nextAction:
      "Wait for the required checks to finish and rerun the read-only command; do not treat progress metadata as success.",
  },
  "checks-missing": {
    kind: "incomplete-evidence",
    summary: "No GitHub Actions checks are visible for the exact pull-request head.",
    nextAction:
      "Wait for checks to appear or diagnose why none ran, then rerun the read-only command; missing checks are not successful verification evidence.",
  },
  "checks-nonterminal": {
    kind: "incomplete-evidence",
    summary: "GitHub Actions checks for the exact pull-request head are not terminal.",
    nextAction:
      "Wait for checks to finish and rerun the read-only command; do not merge or automate recovery from a non-terminal snapshot.",
  },
  "checks-failing": {
    kind: "diagnostic",
    summary: "A terminal GitHub Actions check failed for the exact pull-request head.",
    nextAction:
      "Inspect the failing check evidence and repair the root cause. For a factory-owned pull request, use the bounded factory-ci-repair workflow; never merge or hide the failing evidence.",
  },
  "checks-not-successful": {
    kind: "incomplete-evidence",
    summary:
      "Terminal GitHub Actions checks do not provide successful verification evidence for the exact head.",
    nextAction:
      "Inspect why the conclusion is not success, repair or explain the evidence gap, and rerun the read-only command; skipped or neutral outcomes are not proof of verification.",
  },
  "isolation-unavailable": {
    kind: "incomplete-evidence",
    summary:
      "The configured isolation evidence needed for dynamic pull-request verification is unavailable.",
    nextAction:
      "A human operator should repair the configured isolation provider or deliberately revise repository policy through normal review; do not weaken isolation merely to bypass missing evidence.",
  },
  "high-risk-paths": {
    kind: "human-decision",
    summary: "The changed paths match the configured high-risk or execution-sensitive policy.",
    nextAction:
      "A human operator must explicitly review the risky paths before deciding what to do next; the warning is not merge authorization and is not by itself a factory-visible blocker.",
  },
  "issue-link-missing-close-reference": {
    kind: "incomplete-evidence",
    summary:
      "The factory branch names an issue, but the pull request does not close that same issue.",
    nextAction:
      "Correct the pull-request linkage through normal PR editing so the branch and closing reference identify the same issue, then rerun the read-only command.",
  },
  "issue-link-conflict": {
    kind: "incomplete-evidence",
    summary: "The factory branch and closing reference name conflicting issues.",
    nextAction:
      "Resolve which issue the pull request implements and correct the branch or closing reference through the supported workflow; do not mutate lifecycle labels directly.",
  },
  "issue-link-ambiguous": {
    kind: "incomplete-evidence",
    summary: "Multiple closing issues make lifecycle linkage ambiguous.",
    nextAction:
      "Narrow the pull request to one clear factory issue linkage or split the work, then rerun the read-only command.",
  },
  "issue-metadata-unavailable": {
    kind: "incomplete-evidence",
    summary: "Linked issue metadata could not be read.",
    nextAction:
      "Investigate the metadata read failure and rerun the read-only command; unavailable lifecycle evidence must not be treated as valid or invalid proof.",
  },
  "issue-evidence-generation-changed": {
    kind: "incomplete-evidence",
    summary: "Best-effort mutable linked-issue evidence changed while it was being collected.",
    nextAction:
      "Rerun the read-only command after the linked issue is stable; do not treat mixed lifecycle, event, comment, or binding evidence as current proof.",
  },
  "issue-evidence-generation-unconfirmed": {
    kind: "incomplete-evidence",
    summary:
      "The mutable linked-issue evidence generation could not be confirmed after collection.",
    nextAction:
      "Investigate the issue metadata read or missing generation metadata and rerun the read-only command; unconfirmed lifecycle evidence must not be treated as current proof.",
  },
  "issue-events-incomplete": {
    kind: "incomplete-evidence",
    summary: "Linked issue event history is incomplete, so ready provenance cannot be proven.",
    nextAction:
      "Rerun the read-only command when event history is available; if provenance is still absent, a human operator must review the current specification before any renewal.",
  },
  "issue-lifecycle-invalid": {
    kind: "human-decision",
    summary: "The linked issue does not have exactly one factory lifecycle label.",
    nextAction:
      "A human operator should inspect the lifecycle contradiction and repair it through the documented factory lifecycle workflow; never edit lifecycle labels directly.",
  },
  "issue-not-in-review": {
    kind: "human-decision",
    summary: "The linked issue is not in the coherent factory in-review state for an open PR.",
    nextAction:
      "Use the documented lifecycle transition only when implementation and independent review are actually complete; do not move labels directly or use the transition as merge authorization.",
  },
  "issue-ready-provenance-missing": {
    kind: "human-decision",
    summary: "The linked issue has no recorded factory-ready labeling event.",
    nextAction:
      "A human operator must review the current issue specification and personally complete the documented `issue mark-ready` approval path if it is still appropriate.",
  },
  "issue-ready-binding-missing": {
    kind: "human-decision",
    summary: "The linked issue has no current specification digest binding for its ready approval.",
    nextAction:
      "A human operator must review the current title and body, then personally rerun the repository-prefixed `sfactory issue mark-ready <issue-number>` command; for an in-review legacy PR this renewal preserves the review state and is not merge authorization.",
  },
  "issue-ready-binding-invalid": {
    kind: "human-decision",
    summary:
      "The visible ready specification binding is malformed, stale, mismatched, or otherwise invalid.",
    nextAction:
      "A human operator must review the current title and body, then personally renew approval through `issue mark-ready` if still appropriate; never create, edit, copy, or delete binding comments directly.",
  },
  "issue-ready-binding-unproven": {
    kind: "incomplete-evidence",
    summary: "The ready specification binding state cannot be proven from visible evidence.",
    nextAction:
      "Rerun the read-only command when issue comments and metadata are visible. If binding evidence remains absent or invalid, use the human `issue mark-ready` renewal path rather than editing comments.",
  },
} satisfies Record<PrMergeReadinessReasonCode, PrMergeReadinessGuidance>;

const UNKNOWN_REASON_GUIDANCE: PrMergeReadinessGuidance = {
  kind: "incomplete-evidence",
  summary: "The merge-readiness reason code is not recognized by this renderer.",
  nextAction:
    "Treat the output as read-only incomplete evidence, keep the human-only merge boundary, and consult current factory documentation before acting.",
};

export function mergeReadinessGuidance(code: string): PrMergeReadinessGuidance {
  if (Object.hasOwn(PR_MERGE_READINESS_GUIDANCE, code)) {
    return PR_MERGE_READINESS_GUIDANCE[code as PrMergeReadinessReasonCode];
  }
  return UNKNOWN_REASON_GUIDANCE;
}
