import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { findMatchingPrApproval } from "../../src/core/pr-approvals.js";
import {
  assessPrReviewEvidence,
  parsePrReviewEvidence,
  prReviewEvidenceDirectory,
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

function input(overrides: Record<string, unknown> = {}) {
  return {
    repository: "example/repo",
    specIssue: 42,
    mergeBaseOid: mergeBase,
    headOid: head,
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
});
