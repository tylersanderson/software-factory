import { describe, expect, test } from "vitest";
import type { PrInspection } from "../../src/core/pr-inspection.js";
import {
  assessPrMergeReadiness,
  type PrMergeReadinessAssessment,
  type PrMergeReadinessInput,
} from "../../src/core/pr-merge-readiness.js";
import { extractClosingIssueNumbers } from "../../src/core/pr-linkage.js";
import { formatPrMergeReadinessHuman } from "../../src/cli/pr-merge-readiness-command.js";
import {
  mergeReadinessGuidance,
  PR_MERGE_READINESS_GUIDANCE,
} from "../../src/core/pr-merge-readiness-guidance.js";
import type { PrWatchCheck, PrWatchSnapshot } from "../../src/core/pr-watch.js";

const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);

function inspection(overrides: {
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
    headRefOid: headSha,
    baseRefName: "main",
    baseRefOid: baseSha,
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

function check(
  conclusion: PrWatchCheck["conclusion"],
  status: PrWatchCheck["status"] = "completed",
) {
  return {
    name: "verify",
    workflowName: "CI",
    status,
    conclusion,
    runId: 1001,
    jobId: 2002,
  } satisfies PrWatchCheck;
}

function input(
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
    inspection: overrides.inspection ?? inspection({}),
    prState: overrides.prState ?? "open",
    metadataConfirmation: overrides.metadataConfirmation ?? { state: "stable" },
    actions: overrides.actionsError
      ? { available: false, detail: overrides.actionsError }
      : {
          available: true,
          snapshot: overrides.snapshot ?? {
            checks: [check("success")],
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

function inReviewIssue(): NonNullable<PrMergeReadinessInput["linkage"]["issue"]> {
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

describe("merge-readiness linked issue extraction", () => {
  test("extracts same-repository closing issue references without retaining body text", () => {
    expect(
      extractClosingIssueNumbers("## Summary\n\nCloses #42.\n\nAlso fixed #43 and resolves #42"),
    ).toEqual([42, 43]);
    expect(extractClosingIssueNumbers("mentions #44 without a closing keyword")).toEqual([]);
  });
});

describe("merge-readiness assessment", () => {
  test("reports ready when factory-visible evidence has no blocker", () => {
    const result = assessPrMergeReadiness(input({ issue: inReviewIssue() }));
    expect(result).toMatchObject({
      number: 55,
      headSha,
      baseSha,
      status: "ready",
      reasons: [],
    });
    expect(result.evidence.lifecycle).toMatchObject({ visible: true, issue: 42 });
  });

  test("reports missing untrusted or control-plane approval as blocked", () => {
    const missing = assessPrMergeReadiness(
      input({
        inspection: inspection({ requiredExceptions: ["untrusted"], approved: false }),
        issue: inReviewIssue(),
      }),
    );
    expect(missing.status).toBe("blocked");
    expect(missing.reasons).toContainEqual(
      expect.objectContaining({ code: "approval-missing", impact: "blocker" }),
    );

    for (const kind of ["control-plane", "untrusted"] as const) {
      const result = assessPrMergeReadiness(
        input({
          inspection: inspection({ requiredExceptions: [kind], approved: false }),
          issue: inReviewIssue(),
        }),
      );
      expect(result.reasons[0]?.message).toContain(kind);
    }
  });

  test("reports an approval for a different head or base as blocked", () => {
    const result = assessPrMergeReadiness(
      input({
        inspection: inspection({
          requiredExceptions: ["control-plane"],
          approved: false,
          headBaseMismatch: true,
        }),
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "approval-head-base-mismatch", impact: "blocker" }),
    );
  });

  test("reports failing checks as blocked", () => {
    const result = assessPrMergeReadiness(
      input({
        snapshot: { checks: [check("failure")], checksIncomplete: false },
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "checks-failing", impact: "blocker" }),
    );
  });

  test.each([
    {
      name: "incomplete pagination",
      snapshot: { checks: [check("success")], checksIncomplete: true },
      code: "checks-incomplete",
    },
    {
      name: "missing checks",
      snapshot: { checks: [], checksIncomplete: false },
      code: "checks-missing",
    },
    {
      name: "non-terminal checks",
      snapshot: { checks: [check(null, "in_progress")], checksIncomplete: false },
      code: "checks-nonterminal",
    },
    {
      name: "skipped-only terminal checks",
      snapshot: { checks: [check("skipped")], checksIncomplete: false },
      code: "checks-not-successful",
    },
  ])("reports $name as indeterminate rather than ready", ({ snapshot, code }) => {
    const result = assessPrMergeReadiness(input({ snapshot, issue: inReviewIssue() }));
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code, impact: "indeterminate" }),
    );
  });

  test("reports missing or stale required review evidence as indeterminate", () => {
    for (const status of ["missing", "stale"] as const) {
      const result = assessPrMergeReadiness(
        input({
          inspection: inspection({
            review: {
              required: true,
              status,
              warning: true,
              feature: { status, problems: [] },
              integration: { required: false, status: "not-required", problems: [] },
              problems: [],
            },
          }),
          issue: inReviewIssue(),
        }),
      );
      expect(result.status).toBe("indeterminate");
      expect(result.reasons).toContainEqual(
        expect.objectContaining({
          code: status === "missing" ? "review-evidence-missing" : "review-evidence-stale",
          impact: "indeterminate",
        }),
      );
      expect(result.evidence.review).toMatchObject({
        required: true,
        status,
        warning: true,
        featureStatus: status,
        integrationRequired: false,
        integrationStatus: "not-required",
      });
    }

    const notRequired = assessPrMergeReadiness(
      input({
        inspection: inspection({
          review: {
            required: false,
            status: "missing",
            warning: false,
            feature: { status: "missing", problems: [] },
            integration: { required: false, status: "not-required", problems: [] },
            problems: [],
          },
        }),
        issue: inReviewIssue(),
      }),
    );
    expect(notRequired.status).toBe("ready");
  });

  test("exposes feature and integration review scope detail for integration merge evidence", () => {
    const result = assessPrMergeReadiness(
      input({
        inspection: inspection({
          review: {
            required: true,
            status: "missing",
            warning: true,
            feature: { status: "fresh", problems: [] },
            integration: {
              required: true,
              status: "missing",
              problems: [
                "no integration review evidence matches the current PR head and merge-base",
              ],
            },
            problems: [],
          },
        }),
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "review-evidence-missing", impact: "indeterminate" }),
    );
    expect(
      result.reasons.find((item) => item.code === "review-evidence-missing")?.message,
    ).toContain("feature review fresh; integration review missing");
    expect(result.evidence.review).toMatchObject({
      featureStatus: "fresh",
      integrationRequired: true,
      integrationStatus: "missing",
    });
  });

  test.each([
    {
      name: "incomplete required-check metadata",
      snapshot: {
        checks: [check("success")],
        checksIncomplete: false,
        requiredChecks: [],
        requiredChecksIncomplete: true,
      },
      code: "required-checks-incomplete",
    },
    {
      name: "uninspectable external required checks",
      snapshot: {
        checks: [check("success")],
        checksIncomplete: false,
        requiredChecks: [
          {
            context: "external-required",
            provider: "external" as const,
            providerInspectable: false,
            status: "completed" as const,
            conclusion: "success" as const,
          },
        ],
        requiredChecksIncomplete: false,
      },
      code: "required-checks-uninspectable",
    },
  ])("reports $name as indeterminate", ({ snapshot, code }) => {
    const result = assessPrMergeReadiness(input({ snapshot, issue: inReviewIssue() }));
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code, impact: "indeterminate" }),
    );
    expect(result.evidence.checks).toMatchObject({
      requiredIncomplete: snapshot.requiredChecksIncomplete,
      requiredTotal: snapshot.requiredChecks.length,
    });
  });

  test.each([
    {
      name: "missing required-check evidence",
      requiredCheck: {
        context: "required-verify",
        provider: "github-actions" as const,
        providerInspectable: true,
        status: "missing" as const,
        conclusion: null,
      },
      code: "required-checks-missing",
    },
    {
      name: "non-terminal required-check evidence",
      requiredCheck: {
        context: "required-verify",
        provider: "github-actions" as const,
        providerInspectable: true,
        status: "pending" as const,
        conclusion: null,
      },
      code: "required-checks-nonterminal",
    },
  ])("reports $name as indeterminate", ({ requiredCheck, code }) => {
    const result = assessPrMergeReadiness(
      input({
        snapshot: {
          checks: [check("success")],
          checksIncomplete: false,
          requiredChecks: [requiredCheck],
          requiredChecksIncomplete: false,
        },
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code, impact: "indeterminate" }),
    );
    expect(result.reasons).not.toContainEqual(
      expect.objectContaining({ code: "checks-nonterminal" }),
    );
  });

  test("keeps failing Actions evidence blocked even when required checks are still pending", () => {
    const result = assessPrMergeReadiness(
      input({
        snapshot: {
          checks: [check("failure")],
          checksIncomplete: false,
          requiredChecks: [
            {
              context: "required-verify",
              provider: "github-actions",
              providerInspectable: true,
              status: "pending",
              conclusion: null,
            },
          ],
          requiredChecksIncomplete: false,
        },
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "checks-failing", impact: "blocker" }),
    );
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "required-checks-nonterminal", impact: "indeterminate" }),
    );
  });

  test("reports unavailable Actions metadata as indeterminate", () => {
    const result = assessPrMergeReadiness(
      input({ actionsError: "API unavailable", issue: inReviewIssue() }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "checks-unavailable", impact: "indeterminate" }),
    );
  });

  test("forces indeterminate when pinned PR metadata changes or cannot be confirmed", () => {
    for (const metadataConfirmation of [
      { state: "changed" },
      { state: "unavailable", detail: "confirmation API unavailable" },
    ] as const) {
      const result = assessPrMergeReadiness(
        input({
          metadataConfirmation,
          inspection: inspection({ requiredExceptions: ["control-plane"], approved: false }),
          issue: inReviewIssue(),
        }),
      );
      expect(result.status).toBe("indeterminate");
      expect(result.reasons).toContainEqual(
        expect.objectContaining({
          code:
            metadataConfirmation.state === "changed"
              ? "pr-metadata-changed"
              : "pr-metadata-unavailable",
          impact: "indeterminate",
        }),
      );
    }
  });

  test("forces indeterminate when mutable linked-issue evidence changes or cannot be confirmed", () => {
    for (const confirmation of [
      { state: "changed" },
      { state: "unconfirmed", detail: "confirmation API unavailable" },
    ] as const) {
      const result = assessPrMergeReadiness(
        input({
          issue: { ...inReviewIssue(), confirmation },
        }),
      );
      expect(result.status).toBe("indeterminate");
      expect(result.reasons).toContainEqual(
        expect.objectContaining({
          code:
            confirmation.state === "changed"
              ? "issue-evidence-generation-changed"
              : "issue-evidence-generation-unconfirmed",
          impact: "indeterminate",
        }),
      );
      expect(result.evidence.lifecycle.issueEvidenceConfirmation).toBe(confirmation.state);
    }
  });

  test("redacts secret-like external error detail in machine-readable reasons and evidence", () => {
    const secret = "Bearer abcdefghijklmnop";
    const result = assessPrMergeReadiness(
      input({ actionsError: `request failed with ${secret}`, issue: inReviewIssue() }),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    expect(serialized).toContain("Bearer [redacted]");
  });

  test("reports unavailable required isolation as indeterminate", () => {
    const result = assessPrMergeReadiness(
      input({ isolationAvailable: false, issue: inReviewIssue() }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "isolation-unavailable", impact: "indeterminate" }),
    );
  });

  test("reports provider none as indeterminate even when isolated execution is not required", () => {
    const result = assessPrMergeReadiness(
      input({
        isolationProvider: "none",
        isolationRequired: false,
        isolationAvailable: false,
        issue: inReviewIssue(),
      }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "isolation-unavailable", impact: "indeterminate" }),
    );
  });

  test("keeps relevant risk labeling as a warning rather than silently omitting it", () => {
    const result = assessPrMergeReadiness(
      input({ inspection: inspection({ highRisk: true }), issue: inReviewIssue() }),
    );
    expect(result.status).toBe("ready");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "high-risk-paths", impact: "warning" }),
    );
    expect(result.reasons[0]?.message).toContain("risk:high");
  });

  test("reports merged or closed PRs as blocked", () => {
    for (const overrides of [{ inspection: inspection({ merged: true }) }, { prState: "closed" }]) {
      const result = assessPrMergeReadiness(input({ ...overrides, issue: inReviewIssue() }));
      expect(result.status).toBe("blocked");
      expect(result.reasons).toContainEqual(
        expect.objectContaining({ code: "pr-not-open", impact: "blocker" }),
      );
    }
  });

  test("reports incomplete changed-file metadata as indeterminate", () => {
    const result = assessPrMergeReadiness(
      input({ inspection: inspection({ filesIncomplete: true }), issue: inReviewIssue() }),
    );
    expect(result.status).toBe("indeterminate");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "files-incomplete", impact: "indeterminate" }),
    );
  });

  test("reports a linked issue outside factory:in-review as blocked", () => {
    const result = assessPrMergeReadiness(
      input({
        issue: {
          ...inReviewIssue(),
          lifecycleLabels: ["factory:in-progress"],
          lifecycleState: "factory:in-progress",
        },
      }),
    );
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-not-in-review", impact: "blocker" }),
    );
  });

  test("reports invalid or unproven linked issue lifecycle evidence", () => {
    const invalid = assessPrMergeReadiness(
      input({
        issue: {
          ...inReviewIssue(),
          lifecycleLabels: ["factory:in-review", "factory:ready"],
          validLifecycleState: false,
        },
      }),
    );
    expect(invalid.status).toBe("blocked");
    expect(invalid.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-lifecycle-invalid", impact: "blocker" }),
    );

    const incomplete = assessPrMergeReadiness(
      input({ issue: { ...inReviewIssue(), eventsIncomplete: true } }),
    );
    expect(incomplete.status).toBe("indeterminate");
    expect(incomplete.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-events-incomplete", impact: "indeterminate" }),
    );

    const incompleteWithoutVisibleReadyEvent = assessPrMergeReadiness(
      input({ issue: { ...inReviewIssue(), readyEvent: undefined, eventsIncomplete: true } }),
    );
    expect(incompleteWithoutVisibleReadyEvent.status).toBe("indeterminate");
    expect(incompleteWithoutVisibleReadyEvent.reasons).not.toContainEqual(
      expect.objectContaining({ code: "issue-ready-provenance-missing" }),
    );

    const unavailable = assessPrMergeReadiness(input({ issueLoadError: "not visible" }));
    expect(unavailable.status).toBe("indeterminate");
    expect(unavailable.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-metadata-unavailable", impact: "indeterminate" }),
    );
  });

  test("reports missing ready provenance or invalid specification binding as blocked", () => {
    const missing = assessPrMergeReadiness(
      input({ issue: { ...inReviewIssue(), readyEvent: undefined } }),
    );
    expect(missing.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-ready-provenance-missing", impact: "blocker" }),
    );

    const missingBinding = assessPrMergeReadiness(
      input({
        issue: {
          ...inReviewIssue(),
          readySpecBinding: {
            ...inReviewIssue().readySpecBinding!,
            state: "missing",
          },
        },
      }),
    );
    expect(missingBinding.status).toBe("blocked");
    expect(missingBinding.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-ready-binding-missing", impact: "blocker" }),
    );

    for (const state of ["malformed", "stale", "mismatch"] as const) {
      const invalid = assessPrMergeReadiness(
        input({
          issue: {
            ...inReviewIssue(),
            readySpecBinding: { ...inReviewIssue().readySpecBinding!, state },
          },
        }),
      );
      expect(invalid.status).toBe("blocked");
      expect(invalid.reasons).toContainEqual(
        expect.objectContaining({ code: "issue-ready-binding-invalid", impact: "blocker" }),
      );
    }
  });

  test("reports unproven specification binding evidence as indeterminate", () => {
    for (const readySpecBinding of [
      undefined,
      { ...inReviewIssue().readySpecBinding!, state: "unproven" as const },
    ]) {
      const result = assessPrMergeReadiness(
        input({ issue: { ...inReviewIssue(), readySpecBinding } }),
      );
      expect(result.status).toBe("indeterminate");
      expect(result.reasons).toContainEqual(
        expect.objectContaining({ code: "issue-ready-binding-unproven", impact: "indeterminate" }),
      );
    }
  });

  test("reports a factory branch without a matching close reference as blocked", () => {
    const result = assessPrMergeReadiness(input({ closingIssues: [], issue: inReviewIssue() }));
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-link-missing-close-reference", impact: "blocker" }),
    );
  });

  test("reports conflicting or ambiguous lifecycle linkage without trusting either issue", () => {
    const conflict = assessPrMergeReadiness(
      input({ branchIssue: 42, closingIssues: [43], issue: inReviewIssue() }),
    );
    expect(conflict.status).toBe("blocked");
    expect(conflict.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-link-conflict", impact: "blocker" }),
    );

    const ambiguous = assessPrMergeReadiness(
      input({ closingIssues: [42, 43], issue: inReviewIssue() }),
    );
    expect(ambiguous.status).toBe("indeterminate");
    expect(ambiguous.reasons).toContainEqual(
      expect.objectContaining({ code: "issue-link-ambiguous", impact: "indeterminate" }),
    );
  });

  test("treats an unlinked non-factory PR as outside lifecycle evidence rather than a blocker", () => {
    const result = assessPrMergeReadiness(input({ branchIssue: null, closingIssues: [] }));
    expect(result.status).toBe("ready");
    expect(result.evidence.lifecycle.visible).toBe(false);
  });
});

const expectedReasonCodes = [
  "pr-not-open",
  "pr-metadata-changed",
  "pr-metadata-unavailable",
  "files-incomplete",
  "approval-missing",
  "approval-head-base-mismatch",
  "review-evidence-missing",
  "review-evidence-stale",
  "checks-unavailable",
  "checks-incomplete",
  "required-checks-incomplete",
  "required-checks-uninspectable",
  "required-checks-missing",
  "required-checks-nonterminal",
  "checks-missing",
  "checks-nonterminal",
  "checks-failing",
  "checks-not-successful",
  "isolation-unavailable",
  "high-risk-paths",
  "issue-link-missing-close-reference",
  "issue-link-conflict",
  "issue-link-ambiguous",
  "issue-metadata-unavailable",
  "issue-evidence-generation-changed",
  "issue-evidence-generation-unconfirmed",
  "issue-events-incomplete",
  "issue-lifecycle-invalid",
  "issue-not-in-review",
  "issue-ready-provenance-missing",
  "issue-ready-binding-missing",
  "issue-ready-binding-invalid",
  "issue-ready-binding-unproven",
] as const;

describe("merge-readiness operator guidance", () => {
  test("defines deterministic typed guidance for every current reason code", () => {
    expect(Object.keys(PR_MERGE_READINESS_GUIDANCE)).toEqual([...expectedReasonCodes]);
    for (const code of expectedReasonCodes) {
      const guidance = PR_MERGE_READINESS_GUIDANCE[code];
      expect(guidance.kind).toMatch(/^(human-decision|incomplete-evidence|diagnostic)$/);
      expect(guidance.summary.length).toBeGreaterThan(0);
      expect(guidance.nextAction.length).toBeGreaterThan(0);
      expect(guidance.nextAction).not.toContain("gh pr merge");
    }
  });

  test("fails closed with generic read-only guidance for unknown future codes", () => {
    for (const code of ["future-unknown-code", "__proto__", "constructor", "toString"]) {
      const guidance = mergeReadinessGuidance(code);
      expect(guidance.kind).toBe("incomplete-evidence");
      expect(guidance.summary).toContain("not recognized");
      expect(guidance.nextAction).toContain("read-only");
    }
  });

  test("assessments carry the explicit evidence-domain separation note", () => {
    const result = assessPrMergeReadiness(input({ issue: inReviewIssue() }));
    expect(result.evidenceDomainNote).toContain(
      "GitHub mergeability/check status and factory-visible readiness are separate",
    );
  });

  test("trust-sensitive guidance uses canonical recovery boundaries", () => {
    const review = PR_MERGE_READINESS_GUIDANCE["review-evidence-missing"];
    expect(review.nextAction).toContain("factory-review");
    expect(review.nextAction).toContain("pr record-review");
    expect(review.nextAction).toContain("not independent approval");

    const binding = PR_MERGE_READINESS_GUIDANCE["issue-ready-binding-missing"];
    expect(binding.nextAction).toContain("issue mark-ready");
    expect(binding.nextAction).toContain("in-review legacy");
    expect(binding.nextAction).toContain("not merge authorization");
  });

  test("human rendering uses generic guidance rather than crashing for an unknown future code", () => {
    const result = assessPrMergeReadiness(input({ actionsError: "future evidence unavailable" }));
    const futureAssessment = {
      ...result,
      reasons: [
        {
          code: "future-unknown-code",
          impact: "indeterminate",
          message: "future evidence is unavailable",
        },
      ],
    } as unknown as PrMergeReadinessAssessment;
    const rendered = formatPrMergeReadinessHuman(futureAssessment);
    expect(rendered).toContain("future-unknown-code");
    expect(rendered).toContain("Guidance [incomplete-evidence]");
    expect(rendered).toContain("not recognized");
    expect(rendered).toContain("read-only incomplete evidence");
  });

  test("attaches deterministic guidance to emitted reasons without exposing sensitive evidence", () => {
    const result = assessPrMergeReadiness(
      input({
        inspection: inspection({ requiredExceptions: ["untrusted"], approved: false }),
        issue: inReviewIssue(),
      }),
    );
    const approval = result.reasons.find((item) => item.code === "approval-missing");
    expect(approval?.guidance).toEqual(PR_MERGE_READINESS_GUIDANCE["approval-missing"]);
    expect(approval?.guidance.kind).toBe("human-decision");
    expect(approval?.guidance.nextAction).toContain("pr approve");
    expect(approval?.guidance.nextAction).toContain("not merge authorization");
    expect(JSON.stringify(result)).not.toContain("ISSUE_BODY_SECRET_MARKER");
    expect(JSON.stringify(result)).not.toContain("PR_BODY_SECRET_MARKER");
  });
});
