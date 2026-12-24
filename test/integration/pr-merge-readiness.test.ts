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
  files?: unknown[];
  issueLabels?: string[];
  confirmationHeadSha?: string;
  initiallyMissingBinding?: boolean;
  baseSha?: string;
  headSha?: string;
}): string {
  const files = options.files ?? [{ filename: "src/example.ts" }];
  const issueLabels = options.issueLabels ?? ["factory:in-review"];
  return `const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const configuredHeadSha = ${JSON.stringify(options.headSha ?? "")};
const configuredBaseSha = ${JSON.stringify(options.baseSha ?? "")};
const headSha = configuredHeadSha || oid;
const issueTitle = "fixture issue";
const issueBody = "ISSUE_BODY_SECRET_MARKER";
const statePath = path.join(process.cwd(), ".fake-merge-readiness-state.json");
const includeInitialReadyBinding = ${JSON.stringify(options.initiallyMissingBinding !== true)};
let state = { comments: [], nextCommentId: 1 };
if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, "utf8"));
function saveState() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\\n");
}
if (endpoint === "user") {
  console.log(JSON.stringify({ login: "human-operator" }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/pulls/55") {
  const counterPath = ".merge-readiness-pr-read-count";
  let metadataReads = 0;
  try { metadataReads = Number(fs.readFileSync(counterPath, "utf8")) || 0; } catch {}
  metadataReads += 1;
  fs.writeFileSync(counterPath, String(metadataReads));
  const confirmationHeadSha = ${JSON.stringify(options.confirmationHeadSha ?? "")};
  console.log(JSON.stringify({
    title: "fixture pull request",
    state: "open",
    merged: false,
    body: ${JSON.stringify(options.body ?? "## Summary\n\nCloses #42\n\nPR_BODY_SECRET_MARKER")},
    head: { ref: "feat/issue-42-example", sha: metadataReads > 1 && confirmationHeadSha ? confirmationHeadSha : headSha },
    base: { ref: "main", sha: configuredBaseSha || oid },
    changed_files: ${files.length},
    user: { login: ${JSON.stringify(options.author ?? "app/dependabot")} },
  }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/pulls/55/files?per_page=100&page=1") {
  console.log(JSON.stringify(${JSON.stringify(files)}));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/pulls\\/55\\/files\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/rules/branches/main?per_page=100&page=1") {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/branches/main/protection/required_status_checks") {
  console.log("{}");
  process.exit(0);
}
if (endpoint === "repos/example/repo/actions/runs?head_sha=" + headSha + "&per_page=100&page=1") {
  console.log(JSON.stringify({ workflow_runs: ${JSON.stringify(
    options.actions === "success"
      ? [
          {
            id: 1001,
            name: "CI",
            status: "completed",
            conclusion: "success",
            html_url: "https://github.com/example/repo/actions/runs/1001",
          },
        ]
      : [],
  )} }));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/actions\\/runs\\/1001\\/jobs\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify({ jobs: [] }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42") {
  console.log(JSON.stringify({
    title: issueTitle,
    body: issueBody,
    labels: ${JSON.stringify(issueLabels)}.map((name) => ({ name })),
    updated_at: "2026-01-01T00:00:00Z",
  }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42/events?per_page=100&page=1") {
  console.log(JSON.stringify(${JSON.stringify([readyEvent()])}));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/42\\/events\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42/comments?per_page=100&page=1") {
  const newline = String.fromCharCode(10);
  const titleBytes = Buffer.byteLength(issueTitle, "utf8");
  const bodyBytes = Buffer.byteLength(issueBody, "utf8");
  const canonical = "sfactory-issue-spec-v1" + newline + titleBytes + newline + issueTitle + newline + bodyBytes + newline + issueBody + newline;
  const bindingRecord = {
    schemaVersion: 1,
    kind: "sfactory.issue-ready-binding",
    issue: 42,
    digestAlgorithm: "sha256",
    specDigest: crypto.createHash("sha256").update(canonical, "utf8").digest("hex"),
    specCanonicalization: "sfactory-issue-spec-v1",
    readyEventCreatedAt: "2026-01-01T00:00:00Z",
    approvedBy: { actorLogin: "human-operator" },
    recordedAt: "2026-01-01T00:00:01.000Z",
  };
  const bindingBody = "<!-- sfactory:issue-ready-binding-v1" + newline + JSON.stringify(bindingRecord) + newline + "-->" + newline + newline + "fixture ready binding";
  if (includeInitialReadyBinding && !state.comments.some((comment) => comment.body.includes("sfactory:issue-ready-binding-v1"))) {
    state.comments.push({ id: state.nextCommentId++, body: bindingBody, created_at: "2026-01-01T00:00:01Z", user: { login: "human-operator" } });
  }
  console.log(JSON.stringify(state.comments));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/42\\/comments\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42/comments" && args.includes("POST")) {
  const fieldIndex = args.findIndex((value) => value.startsWith("body="));
  if (fieldIndex < 0) {
    console.error("missing comment body field: " + args.join(" "));
    process.exit(1);
  }
  const created = {
    id: state.nextCommentId++,
    body: args[fieldIndex].slice("body=".length),
    created_at: new Date(Date.parse("2026-01-02T00:00:00Z") + state.comments.length * 1000).toISOString(),
    user: { login: "human-operator" },
  };
  state.comments.push(created);
  saveState();
  console.log(JSON.stringify(created));
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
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
