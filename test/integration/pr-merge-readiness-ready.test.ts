import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { expectCliSuccess, parseCliJson, runCli, runInteractiveCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, git, installFakeGh } from "../helpers/git-fixture.js";
import { writePrReviewEvidence } from "../../src/core/pr-review-evidence.js";
import {
  FAKE_GITHUB_HEAD_SHA,
  GITHUB_ACTIONS_APP_ID,
  fakeRequiredStatusChecksRule,
} from "../helpers/fake-github-api.js";
import {
  fakeMergeReadinessApi,
  installReadinessFixture,
  writeFreshReviewEvidence,
  writeReadinessConfig,
} from "../helpers/pr-merge-readiness-repo.js";

afterEach(() => cleanupTempDirs());

describe("pr merge-readiness ready evidence", () => {
  test("reports a deterministic ready JSON envelope for the pinned head without mutating GitHub state", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, { actions: "success" });
    try {
      const first = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      const second = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expectCliSuccess(second);
      expect(second.stdout).toBe(first.stdout);
      const payload = parseCliJson<{
        schemaVersion: number;
        type: string;
        pr: number;
        headSha: string;
        status: string;
        evidenceDomainNote: string;
        reasons: unknown[];
        evidence: {
          lifecycle: {
            visible: boolean;
            issue?: number;
            lifecycleState?: string;
            readySpecBindingState?: string;
            issueEvidenceConfirmation?: string;
          };
          checks: {
            available: boolean;
            conclusion?: string;
            requiredTotal?: number;
            requiredIncomplete?: boolean;
          };
          review: { required: boolean; status: string; warning: boolean };
        };
      }>(first);

      expect(payload.schemaVersion).toBe(1);
      expect(payload.type).toBe("sfactory.pr-merge-readiness");
      expect(payload.pr).toBe(55);
      expect(payload.headSha).toMatch(/^[0-9a-f]{40}$/);
      expect(payload.status).toBe("ready");
      expect(payload.evidenceDomainNote).toContain(
        "GitHub mergeability/check status and factory-visible readiness are separate",
      );
      expect(payload.reasons).toEqual([]);
      expect(payload.evidence.checks).toMatchObject({
        available: true,
        conclusion: "success",
        requiredTotal: 0,
        requiredIncomplete: false,
      });
      expect(payload.evidence.review).toMatchObject({
        required: true,
        status: "fresh",
        warning: false,
      });
      expect(payload.evidence.lifecycle).toMatchObject({
        visible: true,
        issue: 42,
        lifecycleState: "factory:in-review",
        readySpecBindingState: "matched",
        issueEvidenceConfirmation: "stable",
      });
      expect(first.stdout).not.toContain("PR_BODY_SECRET_MARKER");
      expect(first.stdout).not.toContain("ISSUE_BODY_SECRET_MARKER");

      const invocations = restore.invocations();
      expect(invocations.length).toBeGreaterThan(0);
      expect(
        invocations.some((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE")),
      ).toBe(false);
      expect(invocations.every((entry) => entry.endpoint === "api")).toBe(true);
      expect(
        invocations.some((entry) =>
          entry.argv.some((arg) => String(arg).includes("rules/branches/main")),
        ),
      ).toBe(true);
      expect(
        invocations.some((entry) =>
          entry.argv.some((arg) => String(arg).includes("issues/42/comments")),
        ),
      ).toBe(true);
    } finally {
      restore();
    }
  });

  test("non-empty required-check definitions match same-head check-run and status evidence end to end", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, {
      actions: "success",
      requiredRules: [
        fakeRequiredStatusChecksRule([{ context: "build", integrationId: GITHUB_ACTIONS_APP_ID }]),
      ],
      requiredCheckRuns: [
        {
          id: 3001,
          name: "build",
          headSha: FAKE_GITHUB_HEAD_SHA,
          status: "completed",
          conclusion: "success",
          appId: GITHUB_ACTIONS_APP_ID,
          appSlug: "github-actions",
        },
      ],
      commitStatuses: [
        {
          context: "build",
          headSha: FAKE_GITHUB_HEAD_SHA,
          state: "success",
          url: "https://github.com/example/repo/commit-status/build",
        },
      ],
    });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      const payload = parseCliJson<{
        status: string;
        reasons: unknown[];
        evidence: { checks: { requiredTotal?: number; requiredIncomplete?: boolean } };
      }>(result);
      expect(payload.status).toBe("ready");
      expect(payload.reasons).toEqual([]);
      expect(payload.evidence.checks).toMatchObject({
        requiredTotal: 1,
        requiredIncomplete: false,
      });
      const argv = restore.invocations().map((entry) => entry.argv.join(" "));
      expect(argv.some((entry) => entry.includes("/check-runs?per_page=100&page=1"))).toBe(true);
      expect(argv.some((entry) => entry.includes("/statuses?per_page=100&page=1"))).toBe(true);
    } finally {
      restore();
    }
  });

  test("a renewed in-review legacy binding lets merge-readiness evidence reach matched", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, {
      actions: "success",
      initiallyMissingBinding: true,
    });
    try {
      const before = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(before.status).toBe(1);
      const beforePayload = JSON.parse(before.stdout) as {
        status: string;
        reasons: Array<{ code: string }>;
      };
      expect(beforePayload.status).toBe("blocked");
      expect(beforePayload.reasons).toContainEqual(
        expect.objectContaining({ code: "issue-ready-binding-missing" }),
      );

      const renewed = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
      expectCliSuccess(renewed);

      const after = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      const afterPayload = parseCliJson<{
        status: string;
        evidence: { lifecycle: { lifecycleState?: string; readySpecBindingState?: string } };
      }>(after);
      expect(afterPayload.status).toBe("ready");
      expect(afterPayload.evidence.lifecycle).toMatchObject({
        lifecycleState: "factory:in-review",
        readySpecBindingState: "matched",
      });
    } finally {
      restore();
    }
  });

  test("distinguishes and accepts chained integration review evidence for a base-branch merge", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const initial = git(repo, ["rev-parse", "HEAD"]).trim();
    git(repo, ["checkout", "-q", "-b", "integration-feature"]);
    writeFileSync(path.join(repo, "feature.txt"), "feature\n");
    git(repo, ["add", "feature.txt"]);
    git(repo, ["commit", "-qm", "feature work"]);
    const featureHead = git(repo, ["rev-parse", "HEAD"]).trim();
    git(repo, ["checkout", "-q", "main"]);
    writeFileSync(path.join(repo, "upstream.txt"), "upstream\n");
    git(repo, ["add", "upstream.txt"]);
    git(repo, ["commit", "-qm", "upstream work"]);
    const upstreamHead = git(repo, ["rev-parse", "HEAD"]).trim();
    git(repo, ["checkout", "-q", "integration-feature"]);
    git(repo, ["merge", "-q", "--no-edit", "main"]);
    const integrationHead = git(repo, ["rev-parse", "HEAD"]).trim();
    writeFreshReviewEvidence(repo, featureHead, initial);
    const restore = installFakeGh(repo, {
      api: fakeMergeReadinessApi({
        actions: "success",
        baseSha: upstreamHead,
        headSha: integrationHead,
      }),
    });
    try {
      const missingResult = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(missingResult.status).toBe(1);
      const missing = JSON.parse(missingResult.stdout) as {
        status: string;
        reasons: Array<{ code: string; message: string }>;
        evidence: {
          review: {
            status: string;
            featureStatus: string;
            integrationRequired: boolean;
            integrationStatus: string;
          };
        };
      };
      expect(missing.status).toBe("indeterminate");
      expect(missing.evidence.review).toMatchObject({
        status: "missing",
        featureStatus: "fresh",
        integrationRequired: true,
        integrationStatus: "missing",
      });
      expect(missing.reasons).toContainEqual(
        expect.objectContaining({ code: "review-evidence-missing" }),
      );

      writePrReviewEvidence(repo, {
        repository: "example/repo",
        specIssue: 42,
        mergeBaseOid: upstreamHead,
        headOid: integrationHead,
        reviewKind: "integration",
        integration: {
          firstParentOid: featureHead,
          upstreamOid: upstreamHead,
          featureHeadOid: featureHead,
          featureMergeBaseOid: initial,
        },
        severityCounts: { critical: 0, high: 0, medium: 0, low: 0 },
        findingCounts: { standards: 0, spec: 0 },
        skill: "factory-review",
        packageVersion: "0.2.0",
      });
      const fresh = parseCliJson<{
        status: string;
        reasons: unknown[];
        evidence: {
          review: {
            status: string;
            featureStatus: string;
            integrationRequired: boolean;
            integrationStatus: string;
          };
        };
      }>(runCli(["pr", "merge-readiness", "55", "--json"], repo));
      expect(fresh.status).toBe("ready");
      expect(fresh.reasons).toEqual([]);
      expect(fresh.evidence.review).toMatchObject({
        status: "fresh",
        featureStatus: "fresh",
        integrationRequired: true,
        integrationStatus: "fresh",
      });
    } finally {
      restore();
    }
  });
});
