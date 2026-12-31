import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { findMatchingPrApproval } from "../../src/core/pr-approvals.js";
import {
  assessPrReviewEvidence,
  parsePrReviewEvidence,
  prReviewEvidenceDigest,
  prReviewEvidenceDirectory,
  prReviewSeveritySummary,
  writePrReviewEvidence,
} from "../../src/core/pr-review-evidence.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-review-evidence-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const head = "0123456789abcdef0123456789abcdef01234567";
const mergeBase = "89abcdef0123456789abcdef0123456789abcdef";
const other = "abcdef0123456789abcdef0123456789abcdef0123";

const featureHead = "1".repeat(40);
const integrationHead = "2".repeat(40);
const secondIntegrationHead = "5".repeat(40);
const upstream = "3".repeat(40);
const upstreamAdvanced = "6".repeat(40);
const featureMergeBase = "7".repeat(40);
const alternateFeatureHead = "4".repeat(40);
const alternateFeatureMergeBase = "8".repeat(40);

function integrationInput(overrides: Record<string, unknown> = {}) {
  return input({
    headOid: integrationHead,
    mergeBaseOid: upstream,
    reviewKind: "integration",
    integration: {
      firstParentOid: featureHead,
      upstreamOid: upstream,
      featureHeadOid: featureHead,
      featureMergeBaseOid: featureMergeBase,
    },
    ...overrides,
  });
}

function mergeAssessmentInput(overrides: Record<string, unknown> = {}) {
  const parents: Record<string, string[]> = {
    [integrationHead]: [featureHead, upstream],
    [secondIntegrationHead]: [integrationHead, upstreamAdvanced],
  };
  return {
    repository: "example/repo",
    headOid: integrationHead,
    mergeBaseOid: upstream,
    baseRefOid: upstream,
    linkedIssueNumbers: [42],
    commitParents: (oid: string) => parents[oid],
    isAncestor: (ancestor: string, descendant: string) =>
      ancestor === descendant || (ancestor === upstream && descendant === upstreamAdvanced),
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    repository: "example/repo",
    specIssue: 42,
    mergeBaseOid: mergeBase,
    headOid: head,
    severityCounts: { critical: 0, high: 0, medium: 1, low: 2 },
    findingCounts: { standards: 1, spec: 2 },
    skill: "factory-review",
    packageVersion: "0.2.0",
    reviewedAt: "2026-01-02T03:04:05.000Z",
    ...overrides,
  };
}

describe("PR review evidence", () => {
  test("round-trips a digest-valid record outside the approval artifact store", () => {
    const root = tempDir();
    const written = writePrReviewEvidence(root, input());
    expect(prReviewEvidenceDirectory(root)).toBe(path.join(root, ".factory", "reviews"));
    expect(written.path).not.toContain(`${path.sep}.factory${path.sep}approvals${path.sep}`);
    expect(parsePrReviewEvidence(written.evidence).digest).toBe(written.evidence.digest);

    mkdirSync(path.join(root, ".factory", "approvals"), { recursive: true });
    if (process.platform !== "win32") chmodSync(path.join(root, ".factory", "approvals"), 0o700);
    writeFileSync(
      path.join(root, ".factory", "approvals", path.basename(written.path)),
      JSON.stringify(written.evidence),
      { mode: 0o600 },
    );
    const approval = findMatchingPrApproval(root, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: head,
      baseRefOid: mergeBase,
      exceptionKinds: ["untrusted"],
    });
    expect(approval.approved).toBe(false);
    expect(approval.problems.join("\n")).toContain("ignoring malformed approval artifact");
  });

  test("rejects malformed records, invalid counts, and digest tampering", () => {
    const root = tempDir();
    const written = writePrReviewEvidence(root, input());
    expect(() => parsePrReviewEvidence({ ...written.evidence, specIssue: 0 })).toThrow(
      /spec issue/,
    );
    expect(() =>
      parsePrReviewEvidence({
        ...written.evidence,
        findingCounts: { standards: -1, spec: 0 },
      }),
    ).toThrow(/finding counts/);
    expect(() => parsePrReviewEvidence({ ...written.evidence, skill: "other" })).toThrow(/digest/);
    expect(() => writePrReviewEvidence(root, input({ headOid: "not-a-sha" }))).toThrow(
      /commit IDs/,
    );
  });

  test("an unreadable evidence path degrades to inspectable missing evidence", () => {
    const root = tempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    writeFileSync(path.join(root, ".factory", "reviews"), "not a directory");
    const assessment = assessPrReviewEvidence(root, {
      repository: "example/repo",
      headOid: head,
      mergeBaseOid: mergeBase,
      linkedIssueNumbers: [42],
    });
    expect(assessment.status).toBe("missing");
    expect(assessment.problems.join("\n")).toContain("unreadable or is not a directory");
  });

  test("assesses fresh, stale, and missing evidence against head, merge-base, and issue link", () => {
    const root = tempDir();
    expect(
      assessPrReviewEvidence(root, {
        repository: "example/repo",
        headOid: head,
        mergeBaseOid: mergeBase,
        linkedIssueNumbers: [42],
      }),
    ).toMatchObject({ status: "missing" });

    const written = writePrReviewEvidence(root, input());
    expect(
      assessPrReviewEvidence(root, {
        repository: "example/repo",
        headOid: head,
        mergeBaseOid: mergeBase,
        linkedIssueNumbers: [42],
      }),
    ).toMatchObject({ status: "fresh", evidencePath: written.path });

    for (const assessmentInput of [
      { headOid: other, mergeBaseOid: mergeBase, linkedIssueNumbers: [42] },
      { headOid: head, mergeBaseOid: other, linkedIssueNumbers: [42] },
      { headOid: head, mergeBaseOid: mergeBase, linkedIssueNumbers: [43] },
      { headOid: head, mergeBaseOid: mergeBase, linkedIssueNumbers: [42, 43] },
      { headOid: head, mergeBaseOid: mergeBase, linkedIssueNumbers: [] },
    ]) {
      expect(
        assessPrReviewEvidence(root, { repository: "example/repo", ...assessmentInput }).status,
      ).toBe("stale");
    }
  });

  test("round-trips schema v3 feature and integration records with digest-bound severity counts", () => {
    const root = tempDir();
    const feature = writePrReviewEvidence(root, input({ reviewKind: "feature" }));
    expect(feature.evidence.schemaVersion).toBe(3);
    expect(feature.evidence.reviewKind).toBe("feature");
    expect(feature.evidence.severityCounts).toEqual({
      critical: 0,
      high: 0,
      medium: 1,
      low: 2,
    });
    expect(JSON.stringify(feature.evidence)).not.toContain("finding text");

    const integration = writePrReviewEvidence(root, integrationInput());
    expect(integration.evidence).toMatchObject({
      schemaVersion: 3,
      reviewKind: "integration",
      integration: {
        firstParentOid: featureHead,
        upstreamOid: upstream,
        featureHeadOid: featureHead,
        featureMergeBaseOid: featureMergeBase,
      },
    });
    expect(parsePrReviewEvidence(integration.evidence).digest).toBe(integration.evidence.digest);
    expect(() =>
      parsePrReviewEvidence({
        ...integration.evidence,
        integration: {
          ...integration.evidence.integration!,
          firstParentOid: alternateFeatureHead,
        },
      }),
    ).toThrow(/digest/);
  });

  test("rejects invalid review-kind schema combinations and malformed integration tuples", () => {
    const root = tempDir();
    expect(() => writePrReviewEvidence(root, integrationInput({ integration: undefined }))).toThrow(
      /integration review evidence requires/,
    );
    expect(() =>
      writePrReviewEvidence(
        root,
        input({
          reviewKind: "feature",
          integration: {
            firstParentOid: featureHead,
            upstreamOid: upstream,
            featureHeadOid: featureHead,
            featureMergeBaseOid: featureMergeBase,
          },
        }),
      ),
    ).toThrow(/must not include integration/);

    const written = writePrReviewEvidence(root, input());
    expect(() => parsePrReviewEvidence({ ...written.evidence, schemaVersion: 1 })).toThrow(
      /schemaVersion 1 records cannot include reviewKind/,
    );
    expect(() =>
      writePrReviewEvidence(
        root,
        input({ severityCounts: { critical: 1, high: 0, medium: 0, low: 0 } }),
      ),
    ).toThrow(/severity counts must sum/);
    expect(() => parsePrReviewEvidence({ ...written.evidence, severityCounts: undefined })).toThrow(
      /requires severityCounts/,
    );
    expect(() =>
      parsePrReviewEvidence({
        ...written.evidence,
        schemaVersion: 2,
        severityCounts: undefined,
      }),
    ).toThrow(/digest/);
    const integration = writePrReviewEvidence(root, integrationInput());
    expect(() =>
      parsePrReviewEvidence({
        ...integration.evidence,
        integration: {
          firstParentOid: "not-a-sha",
          upstreamOid: upstream,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    ).toThrow(/integration review commit IDs/);
  });

  test("continues to interpret digest-valid schema v1 records as legacy feature reviews", () => {
    const root = tempDir();
    const legacyBase = {
      schemaVersion: 1 as const,
      type: "sfactory.pr-review-evidence" as const,
      repository: "example/repo",
      specIssue: 42,
      mergeBaseOid: mergeBase,
      headOid: head,
      findingCounts: { standards: 0, spec: 0 },
      skill: "factory-review",
      packageVersion: "0.2.0",
      reviewedAt: "2026-01-02T03:04:05.000Z",
    };
    const legacy = { ...legacyBase, digest: prReviewEvidenceDigest(legacyBase) };
    mkdirSync(prReviewEvidenceDirectory(root), { recursive: true });
    writeFileSync(
      path.join(prReviewEvidenceDirectory(root), `${legacy.digest}.json`),
      JSON.stringify(legacy),
    );

    const assessment = assessPrReviewEvidence(root, {
      repository: "example/repo",
      headOid: head,
      mergeBaseOid: mergeBase,
      linkedIssueNumbers: [42],
    });
    expect(assessment.status).toBe("fresh");
    expect(assessment.feature.status).toBe("fresh");
    expect(assessment.integration).toMatchObject({ required: false, status: "not-required" });
    expect(assessment.evidence?.schemaVersion).toBe(1);
  });

  test("continues to read digest-valid schema v2 records without forging severity counts", () => {
    const root = tempDir();
    const legacyBase = {
      schemaVersion: 2 as const,
      type: "sfactory.pr-review-evidence" as const,
      repository: "example/repo",
      specIssue: 42,
      mergeBaseOid: mergeBase,
      headOid: head,
      reviewKind: "feature" as const,
      findingCounts: { standards: 0, spec: 0 },
      skill: "factory-review",
      packageVersion: "0.2.0",
      reviewedAt: "2026-01-02T03:04:05.000Z",
    };
    const legacy = { ...legacyBase, digest: prReviewEvidenceDigest(legacyBase) };
    mkdirSync(prReviewEvidenceDirectory(root), { recursive: true });
    writeFileSync(
      path.join(prReviewEvidenceDirectory(root), `${legacy.digest}.json`),
      JSON.stringify(legacy),
    );

    const assessment = assessPrReviewEvidence(root, {
      repository: "example/repo",
      headOid: head,
      mergeBaseOid: mergeBase,
      linkedIssueNumbers: [42],
    });
    expect(assessment.status).toBe("fresh");
    expect(assessment.evidence?.schemaVersion).toBe(2);
    expect(assessment.evidence?.severityCounts).toBeUndefined();
    expect(
      prReviewSeveritySummary(assessment),
      "v1/v2 evidence must not synthesize severity counts",
    ).toBeUndefined();
  });

  test("severity summary aggregates only fresh schema v3 evidence", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input());
    const fresh = assessPrReviewEvidence(root, {
      repository: "example/repo",
      headOid: head,
      mergeBaseOid: mergeBase,
      linkedIssueNumbers: [42],
    });
    expect(fresh.status).toBe("fresh");
    expect(prReviewSeveritySummary(fresh)).toEqual({
      severityCounts: { critical: 0, high: 0, medium: 1, low: 2 },
      blockingFindings: 0,
    });

    const stale = assessPrReviewEvidence(root, {
      repository: "example/repo",
      headOid: other,
      mergeBaseOid: mergeBase,
      linkedIssueNumbers: [42],
    });
    expect(stale.status).toBe("stale");
    expect(prReviewSeveritySummary(stale)).toBeUndefined();
  });

  test("rejects severity counts on legacy schema v1/v2 records", () => {
    const root = tempDir();
    const written = writePrReviewEvidence(root, input());
    expect(() => parsePrReviewEvidence({ ...written.evidence, schemaVersion: 2 })).toThrow(
      /cannot include severityCounts/,
    );
    expect(() => parsePrReviewEvidence({ ...written.evidence, schemaVersion: 1 })).toThrow(
      /cannot include severityCounts|reviewKind/,
    );
  });

  test("assesses fresh chained feature and integration evidence for an exact merge commit", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    const integration = writePrReviewEvidence(root, integrationInput());

    const assessment = assessPrReviewEvidence(root, mergeAssessmentInput());
    expect(assessment.status).toBe("fresh");
    expect(assessment.feature.status).toBe("fresh");
    expect(assessment.integration).toMatchObject({
      required: true,
      status: "fresh",
      evidencePath: integration.path,
    });
  });

  test("a fresh exact feature re-review of the merge head supersedes integration evidence", () => {
    const root = tempDir();
    writePrReviewEvidence(
      root,
      input({
        headOid: integrationHead,
        mergeBaseOid: upstream,
        reviewKind: "feature",
      }),
    );

    const assessment = assessPrReviewEvidence(root, mergeAssessmentInput());
    expect(assessment.status).toBe("fresh");
    expect(assessment.feature.status).toBe("fresh");
    expect(assessment.integration).toMatchObject({ required: false, status: "not-required" });
  });

  test("assesses repeated integration merges through the prior integration head", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(root, integrationInput());
    writePrReviewEvidence(
      root,
      integrationInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        integration: {
          firstParentOid: integrationHead,
          upstreamOid: upstreamAdvanced,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    );

    const assessment = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        baseRefOid: upstreamAdvanced,
      }),
    );
    expect(assessment.status).toBe("fresh");
    expect(assessment.feature.status).toBe("fresh");
    expect(assessment.integration.status).toBe("fresh");
  });

  test("distinguishes missing feature evidence from missing integration evidence", () => {
    const integrationOnlyRoot = tempDir();
    writePrReviewEvidence(integrationOnlyRoot, integrationInput());
    const integrationOnly = assessPrReviewEvidence(integrationOnlyRoot, mergeAssessmentInput());
    expect(integrationOnly.status).toBe("missing");
    expect(integrationOnly.feature.status).toBe("missing");
    expect(integrationOnly.integration.status).toBe("fresh");

    const featureOnlyRoot = tempDir();
    writePrReviewEvidence(
      featureOnlyRoot,
      input({ headOid: featureHead, mergeBaseOid: featureMergeBase }),
    );
    const featureOnly = assessPrReviewEvidence(featureOnlyRoot, mergeAssessmentInput());
    expect(featureOnly.status).toBe("missing");
    expect(featureOnly.feature.status).toBe("fresh");
    expect(featureOnly.integration.status).toBe("missing");
  });

  test("integration evidence for one merge commit does not become fresh after head movement", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(root, integrationInput());

    const moved = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        baseRefOid: upstreamAdvanced,
      }),
    );
    expect(moved.status).not.toBe("fresh");
    expect(moved.integration.status).toBe("stale");

    const wrongMergeBase = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({ mergeBaseOid: upstreamAdvanced, baseRefOid: upstreamAdvanced }),
    );
    expect(wrongMergeBase.status).toBe("stale");
    expect(wrongMergeBase.integration.status).toBe("stale");
  });

  test("repeated integration evidence cannot hide a missing intermediate integration review", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(
      root,
      integrationInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        integration: {
          firstParentOid: integrationHead,
          upstreamOid: upstreamAdvanced,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    );

    const assessment = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        baseRefOid: upstreamAdvanced,
      }),
    );
    expect(assessment.status).toBe("missing");
    expect(assessment.integration.status).toBe("fresh");
    expect(assessment.feature.status).toBe("missing");
    expect(assessment.feature.problems.join("\n")).toContain(
      "does not reach pinned feature review",
    );
  });

  test("repeated integration evidence is stale when chained records pin inconsistent feature tuples", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(
      root,
      integrationInput({
        integration: {
          firstParentOid: featureHead,
          upstreamOid: upstream,
          featureHeadOid: alternateFeatureHead,
          featureMergeBaseOid: alternateFeatureMergeBase,
        },
      }),
    );
    writePrReviewEvidence(
      root,
      integrationInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        integration: {
          firstParentOid: integrationHead,
          upstreamOid: upstreamAdvanced,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    );

    const assessment = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        baseRefOid: upstreamAdvanced,
      }),
    );
    expect(assessment.status).toBe("stale");
    expect(assessment.integration.status).toBe("fresh");
    expect(assessment.feature.status).toBe("stale");
    expect(assessment.feature.problems.join("\n")).toContain("inconsistent feature review commits");
  });

  test("an integration chain is stale when an intermediate upstream is not in the current base", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(root, integrationInput());
    writePrReviewEvidence(
      root,
      integrationInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        integration: {
          firstParentOid: integrationHead,
          upstreamOid: upstreamAdvanced,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    );

    const assessment = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({
        headOid: secondIntegrationHead,
        mergeBaseOid: upstreamAdvanced,
        baseRefOid: upstreamAdvanced,
        isAncestor: (ancestor: string, descendant: string) =>
          ancestor === descendant ||
          (ancestor === upstreamAdvanced && descendant === upstreamAdvanced),
      }),
    );
    expect(assessment.status).toBe("stale");
    expect(assessment.integration.status).toBe("fresh");
    expect(assessment.feature.status).toBe("stale");
    expect(assessment.feature.problems.join("\n")).toContain("not an ancestor");
  });

  test("integration evidence is stale when its merge-base is not the incorporated upstream commit", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(root, integrationInput({ mergeBaseOid: featureMergeBase }));

    const assessment = assessPrReviewEvidence(
      root,
      mergeAssessmentInput({ mergeBaseOid: featureMergeBase }),
    );
    expect(assessment.status).toBe("stale");
    expect(assessment.integration.status).toBe("stale");
    expect(assessment.integration.problems.join("\n")).toContain(
      "does not match incorporated upstream commit",
    );
  });

  test("integration evidence is stale when its recorded parents do not match the merge commit", () => {
    const root = tempDir();
    writePrReviewEvidence(root, input({ headOid: featureHead, mergeBaseOid: featureMergeBase }));
    writePrReviewEvidence(
      root,
      integrationInput({
        integration: {
          firstParentOid: alternateFeatureHead,
          upstreamOid: upstream,
          featureHeadOid: featureHead,
          featureMergeBaseOid: featureMergeBase,
        },
      }),
    );

    const assessment = assessPrReviewEvidence(root, mergeAssessmentInput());
    expect(assessment.status).toBe("stale");
    expect(assessment.integration.status).toBe("stale");
    expect(assessment.integration.problems.join("\n")).toContain("first parent");
  });

  test("integration chains require the pinned feature head and merge-base exactly", () => {
    const root = tempDir();
    writePrReviewEvidence(
      root,
      input({ headOid: featureHead, mergeBaseOid: alternateFeatureMergeBase }),
    );
    writePrReviewEvidence(root, integrationInput());

    const assessment = assessPrReviewEvidence(root, mergeAssessmentInput());
    expect(assessment.status).toBe("stale");
    expect(assessment.feature.status).toBe("stale");
    expect(assessment.feature.problems.join("\n")).toContain("pinned feature review merge-base");
    expect(assessment.integration.status).toBe("fresh");
  });
});
