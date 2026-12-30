import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo } from "../helpers/git-fixture.js";
import {
  installReadinessFixture,
  writeReadinessConfig,
} from "../helpers/pr-merge-readiness-repo.js";

afterEach(() => cleanupTempDirs());

describe("pr merge-readiness blocked reasons and guidance", () => {
  test("prints a blocked report to stdout and exits nonzero without invoking mutations", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo, []);
    const restore = installReadinessFixture(repo, { actions: "success" });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        type: string;
        status: string;
        reasons: Array<{
          code: string;
          impact: string;
          guidance: { kind: string; summary: string; nextAction: string };
        }>;
      };
      expect(payload.type).toBe("sfactory.pr-merge-readiness");
      expect(payload.status).toBe("blocked");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({
          code: "approval-missing",
          impact: "blocker",
          guidance: expect.objectContaining({
            kind: "human-decision",
            summary: expect.any(String),
            nextAction: expect.stringContaining("pr approve"),
          }),
        }),
      );
      expect(JSON.stringify(payload.reasons)).not.toContain("PR_BODY_SECRET_MARKER");
      expect(JSON.stringify(payload.reasons)).not.toContain("ISSUE_BODY_SECRET_MARKER");
      expect(JSON.stringify(payload.reasons)).not.toContain(".factory/");
      expect(
        restore
          .invocations()
          .some((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE")),
      ).toBe(false);

      const human = runCli(["pr", "merge-readiness", "55"], repo);
      expect(human.status).toBe(1);
      expect(human.stderr).toBe("");
      expect(human.stdout).toContain("merge readiness: blocked");
      expect(human.stdout).toContain("[blocker] approval-missing");
      expect(human.stdout).toContain("not a merge instruction");
      expect(human.stdout).not.toContain("PR_BODY_SECRET_MARKER");
    } finally {
      restore();
    }
  });

  test("groups mixed blocker, indeterminate, and warning guidance deterministically in human output", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo, [], ["src/**"]);
    const restore = installReadinessFixture(repo, { actions: "missing" });
    try {
      const result = runCli(["pr", "merge-readiness", "55"], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Evidence domains");
      expect(result.stdout).toContain(
        "GitHub mergeability/check status and factory-visible readiness are separate",
      );
      expect(result.stdout).toContain("not a merge instruction");
      expect(result.stdout).toContain("[blocker] approval-missing");
      expect(result.stdout).toContain("[indeterminate] checks-missing");
      expect(result.stdout).toContain("[warning] high-risk-paths");
      expect(result.stdout).toContain("Guidance [human-decision]");
      expect(result.stdout).toContain("Guidance [incomplete-evidence]");
      expect(result.stdout).toContain("Next action:");
      expect(result.stdout).toContain("not merge authorization");

      const blockers = result.stdout.indexOf("Blockers");
      const indeterminate = result.stdout.indexOf("Incomplete or indeterminate evidence");
      const warnings = result.stdout.indexOf("Warnings");
      expect(blockers).toBeGreaterThanOrEqual(0);
      expect(indeterminate).toBeGreaterThan(blockers);
      expect(warnings).toBeGreaterThan(indeterminate);
    } finally {
      restore();
    }
  });
});
