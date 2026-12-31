import { writeFactoryConfig, git, installFakeGh } from "./git-fixture.js";
import { writePrReviewEvidence } from "../../src/core/pr-review-evidence.js";
import {
  FAKE_GITHUB_HEAD_SHA,
  fakeGitHubApi,
  type FakeGitHubCheckRunInput,
  type FakeGitHubCommitStatusInput,
  type FakeGitHubEndpointOverride,
  type FakeGitHubFileInput,
} from "./fake-github-api.js";

export function readyEvent(): unknown {
  return {
    event: "labeled",
    label: { name: "factory:ready" },
    actor: { login: "human-operator" },
    created_at: "2026-01-01T00:00:00Z",
  };
}

export interface MergeReadinessApiOptions {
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
}

export function fakeMergeReadinessApi(options: MergeReadinessApiOptions): string {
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

export function writeReadinessConfig(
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

/**
 * Binds evidence to the current `HEAD` by default. Call it AFTER `installFakeGh` (which commits and
 * moves `HEAD`); otherwise the evidence is stale. Prefer `installReadinessFixture`.
 */
export function writeFreshReviewEvidence(
  repo: string,
  head?: string,
  mergeBase?: string,
  severityCounts = { critical: 0, high: 0, medium: 0, low: 0 },
): void {
  const resolvedHead = head ?? git(repo, ["rev-parse", "HEAD"]).trim();
  const total =
    severityCounts.critical + severityCounts.high + severityCounts.medium + severityCounts.low;
  writePrReviewEvidence(repo, {
    repository: "example/repo",
    specIssue: 42,
    mergeBaseOid: mergeBase ?? resolvedHead,
    headOid: resolvedHead,
    severityCounts,
    findingCounts: { standards: total, spec: 0 },
    skill: "factory-review",
    packageVersion: "0.2.0",
  });
}

export function installReadinessFixture(
  repo: string,
  options: MergeReadinessApiOptions,
): ReturnType<typeof installFakeGh> {
  const restore = installFakeGh(repo, { api: fakeMergeReadinessApi(options) });
  writeFreshReviewEvidence(repo);
  return restore;
}
