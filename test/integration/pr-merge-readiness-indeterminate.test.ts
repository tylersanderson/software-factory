import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo } from "../helpers/git-fixture.js";
import {
  installReadinessFixture,
  writeReadinessConfig,
} from "../helpers/pr-merge-readiness-repo.js";

afterEach(() => cleanupTempDirs());

describe("pr merge-readiness indeterminate evidence", () => {
  test("reports missing checks as indeterminate rather than ready", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, { actions: "missing" });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        status: string;
        reasons: Array<{ code: string; impact: string }>;
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({ code: "checks-missing", impact: "indeterminate" }),
      );
    } finally {
      restore();
    }
  });

  test("reports indeterminate instead of mixing lifecycle evidence when the linked issue generation changes during collection", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, {
      actions: "success",
      mutateIssueOnConfirmation: true,
    });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        status: string;
        reasons: Array<{ code: string; impact: string }>;
        evidence: { lifecycle: { issueEvidenceConfirmation?: string } };
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({
          code: "issue-evidence-generation-changed",
          impact: "indeterminate",
        }),
      );
      expect(payload.evidence.lifecycle.issueEvidenceConfirmation).toBe("changed");
      expect(result.stdout).not.toContain("ISSUE_BODY_SECRET_MARKER");
    } finally {
      restore();
    }
  });

  test("reports indeterminate when the linked issue generation cannot be confirmed", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installReadinessFixture(repo, {
      actions: "success",
      endpointOverrides: [
        {
          endpoint: "repos/example/repo/issues/42",
          response: {
            title: "fixture issue",
            body: "ISSUE_BODY_SECRET_MARKER",
            labels: [{ name: "factory:in-review" }],
          },
        },
      ],
    });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        status: string;
        reasons: Array<{ code: string; impact: string; message: string }>;
        evidence: { lifecycle: { issueEvidenceConfirmation?: string } };
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({
          code: "issue-evidence-generation-unconfirmed",
          impact: "indeterminate",
        }),
      );
      expect(payload.evidence.lifecycle.issueEvidenceConfirmation).toBe("unconfirmed");
      expect(result.stdout).not.toContain("ISSUE_BODY_SECRET_MARKER");
    } finally {
      restore();
    }
  });

  test("reports indeterminate instead of mixing evidence when the pinned head changes during collection", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const replacementHead = "c".repeat(40);
    const restore = installReadinessFixture(repo, {
      actions: "success",
      confirmationHeadSha: replacementHead,
    });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        headSha: string;
        status: string;
        reasons: Array<{ code: string; impact: string }>;
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.headSha).not.toBe(replacementHead);
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({ code: "pr-metadata-changed", impact: "indeterminate" }),
      );
    } finally {
      restore();
    }
  });
});
