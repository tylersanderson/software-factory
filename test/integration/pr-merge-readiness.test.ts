import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  expectCliJsonFailure,
  expectCliSuccess,
  parseCliJson,
  runCli,
  runInteractiveCli,
} from "../helpers/cli.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";
import { writePrReviewEvidence } from "../../src/core/pr-review-evidence.js";
import {
  FAKE_GITHUB_HEAD_SHA,
  GITHUB_ACTIONS_APP_ID,
  fakeGitHubApi,
  fakeRequiredStatusChecksRule,
  type FakeGitHubCheckRunInput,
  type FakeGitHubCommitStatusInput,
  type FakeGitHubEndpointOverride,
  type FakeGitHubFileInput,
} from "../helpers/fake-github-api.js";

afterEach(() => cleanupTempDirs());

function readyEvent(): unknown {
  return {
    event: "labeled",
    label: { name: "factory:ready" },
    actor: { login: "human-operator" },
    created_at: "2026-01-01T00:00:00Z",
  };
}

function fakeMergeReadinessApi(options: {
  actions: "success" | "missing";
  author?: string;
  body?: string;
  files?: FakeGitHubFileInput[];
  issueLabels?: string[];
  confirmationHeadSha?: string;
  mutateIssueOnConfirmation?: boolean;
  initiallyMissingBinding?: boolean;
  baseSha?: string;
  headSha?: string;
  endpointOverrides?: FakeGitHubEndpointOverride[];
  requiredRules?: Record<string, unknown>[];
  protectionRequiredStatusChecks?: Record<string, unknown>;
  requiredCheckRuns?: FakeGitHubCheckRunInput[];
  commitStatuses?: FakeGitHubCommitStatusInput[];
}): string {
  const files = options.files ?? [{ filename: "src/example.ts" }];
  const issueLabels = options.issueLabels ?? ["factory:in-review"];
  return fakeGitHubApi({
    statePath: ".fake-merge-readiness-state.json",
    endpointOverrides: options.endpointOverrides,
    pulls: [
      {
        number: 55,
        title: "fixture pull request",
        state: "open",
        merged: false,
        body: options.body ?? "## Summary\n\nCloses #42\n\nPR_BODY_SECRET_MARKER",
        headRef: "feat/issue-42-example",
        ...(options.baseSha ? { baseSha: options.baseSha } : {}),
        ...(options.headSha ? { headSha: options.headSha } : {}),
        author: options.author ?? "app/dependabot",
        files,
        ...(options.confirmationHeadSha
          ? { confirmationHeadSha: options.confirmationHeadSha }
          : {}),
      },
    ],
    workflowRuns:
      options.actions === "success"
        ? [
            {
              id: 1001,
              name: "CI",
              headSha: options.headSha ?? FAKE_GITHUB_HEAD_SHA,
              status: "completed",
              conclusion: "success",
              url: "https://github.com/example/repo/actions/runs/1001",
            },
          ]
        : [],
    workflowJobs: [{ runId: 1001, jobs: [] }],
    rulesets: [{ branch: "main", rules: options.requiredRules ?? [] }],
    branchProtection: [
      {
        branch: "main",
        requiredStatusChecks: options.protectionRequiredStatusChecks ?? {},
      },
    ],
    checkRuns: options.requiredCheckRuns ?? [],
    commitStatuses: options.commitStatuses ?? [],
    issues: [
      {
        number: 42,
        title: "fixture issue",
        body: "ISSUE_BODY_SECRET_MARKER",
        labels: issueLabels,
        events: [readyEvent()],
        includeReadyBinding: options.initiallyMissingBinding !== true,
        ...(options.mutateIssueOnConfirmation
          ? { metadataReadMutation: { read: 2, title: "fixture issue changed during collection" } }
          : {}),
      },
    ],
  });
}

function writeReadinessConfig(
  repo: string,
  trustedAuthors: string[] = ["app/dependabot"],
  riskPaths: string[] = [],
): void {
  writeFactoryConfig(repo, {
    security: {
      lifecycleMode: "strict",
      readyApprovers: ["human-operator"],
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    },
    worktree: {
      copyFiles: [],
      setupCommands: [],
      prCheckout: "trusted-authors",
      prSetup: "never",
      trustedPrAuthors: trustedAuthors,
    },
    isolation: {
      provider: "custom",
      customRunner: { executable: "node", args: ["{worktree}", "{command}"] },
    },
    ...(riskPaths.length > 0 ? { risk: { paths: riskPaths } } : {}),
  });
}

function writeFreshReviewEvidence(repo: string, head?: string, mergeBase?: string): void {
  const resolvedHead = head ?? git(repo, ["rev-parse", "HEAD"]).trim();
  writePrReviewEvidence(repo, {
    repository: "example/repo",
    specIssue: 42,
    mergeBaseOid: mergeBase ?? resolvedHead,
    headOid: resolvedHead,
    findingCounts: { standards: 0, spec: 0 },
    skill: "factory-review",
    packageVersion: "0.2.0",
  });
}

function installReadinessFixture(
  repo: string,
  options: Parameters<typeof fakeMergeReadinessApi>[0],
): ReturnType<typeof installFakeGh> {
  const restore = installFakeGh(repo, { api: fakeMergeReadinessApi(options) });
  writeFreshReviewEvidence(repo);
  return restore;
}

describe("pr merge-readiness command", () => {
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

  test("uses the versioned JSON error envelope for fatal errors in JSON mode", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    expectCliJsonFailure(runCli(["pr", "merge-readiness", "0", "--json"], repo), "INVALID_INPUT");
  });

  test("help states that readiness is not a merge instruction", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["help", "pr"], repo);
    expectCliSuccess(result);
    expect(result.stdout).toContain("merge-readiness");
    expect(result.stdout).toContain("not a merge instruction");
  });
});
