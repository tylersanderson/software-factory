import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { packageVersion } from "../../src/core/package-meta.js";
import { expectCliJsonFailure, expectCliSuccess, parseCliJson, runCli } from "../helpers/cli.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const HEAD_SHA = "a".repeat(40);

interface FakeJob {
  name: string;
  status: string;
  conclusion: string | null;
  runId?: number;
  jobId?: number;
  url?: string | null;
}

interface FakeRequiredCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  appId?: number;
  appSlug?: string;
  id?: number;
  url?: string;
  headSha?: string;
}

interface FakeCommitStatus {
  context: string;
  state: string;
  url?: string;
}

function job(name: string, status: string, conclusion: string | null): FakeJob {
  return { name, status, conclusion };
}

function fakeWatchApi(options: {
  snapshots: FakeJob[][];
  failPull?: boolean;
  failSecondPoll?: boolean;
  headRef?: string;
  headSha?: string;
  merged?: boolean;
  state?: "open" | "closed";
  requiredRules?: unknown[];
  requiredRulesAlwaysFull?: boolean;
  protectionRequiredChecks?: Array<{ context: string; appId?: number }>;
  requiredCheckRuns?: FakeRequiredCheckRun[];
  commitStatuses?: FakeCommitStatus[];
}): string {
  const stateDir = makeTempDir("sfactory-watch-state-");
  const counterPath = path.join(stateDir, "count");
  const snapshots = options.snapshots.map((snapshot) =>
    snapshot.map((entry, index) => ({
      id: entry.jobId ?? 202 + index,
      run_id: entry.runId ?? 101,
      name: entry.name,
      status: entry.status,
      conclusion: entry.conclusion,
      ...(entry.url === null
        ? {}
        : {
            html_url:
              entry.url ??
              `https://github.com/example/repo/actions/runs/${entry.runId ?? 101}/job/${entry.jobId ?? 202 + index}`,
          }),
    })),
  );
  return `const fs = require("node:fs");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const counterPath = ${JSON.stringify(counterPath)};
const snapshots = ${JSON.stringify(snapshots)};
const sha = ${JSON.stringify(options.headSha ?? HEAD_SHA)};
const headRef = ${JSON.stringify(options.headRef ?? "feat/issue-38-ci-watch")};
const merged = ${JSON.stringify(options.merged === true)};
const state = ${JSON.stringify(options.state ?? "open")};
const requiredRules = ${JSON.stringify(options.requiredRules ?? [])};
const requiredRulesAlwaysFull = ${JSON.stringify(options.requiredRulesAlwaysFull === true)};
const protectionRequiredChecks = ${JSON.stringify(options.protectionRequiredChecks ?? null)};
const requiredCheckRuns = ${JSON.stringify(
    (options.requiredCheckRuns ?? []).map((entry, index) => ({
      id: entry.id ?? 900 + index,
      name: entry.name,
      head_sha: entry.headSha ?? options.headSha ?? HEAD_SHA,
      status: entry.status,
      conclusion: entry.conclusion,
      html_url: entry.url ?? `https://github.com/example/repo/checks/${entry.name}`,
      ...(entry.appId !== undefined || entry.appSlug !== undefined
        ? { app: { id: entry.appId ?? null, slug: entry.appSlug ?? null } }
        : {}),
    })),
  )};
const commitStatuses = ${JSON.stringify(
    (options.commitStatuses ?? []).map((entry) => ({
      context: entry.context,
      state: entry.state,
      target_url: entry.url ?? null,
    })),
  )};
function readCount() {
  try { return Number(fs.readFileSync(counterPath, "utf8")); } catch { return 0; }
}
if (/^repos\\/example\\/repo\\/pulls\\/55$/.test(endpoint)) {
  if (${JSON.stringify(options.failPull === true)}) {
    console.error("simulated pull metadata failure");
    process.exit(1);
  }
  console.log(JSON.stringify({
    title: "fixture pull request",
    state,
    merged,
    merged_at: merged ? "2026-01-02T00:00:00Z" : null,
    head: { ref: headRef, sha },
    base: { ref: "main", sha },
    user: { login: "factory-agent" },
  }));
  process.exit(0);
}
const runsMatch = endpoint.match(/^repos\\/example\\/repo\\/actions\\/runs\\?head_sha=([0-9a-f]{40})&per_page=100&page=(\\d+)$/);
if (runsMatch) {
  const page = Number(runsMatch[2]);
  if (runsMatch[1] !== sha) {
    console.error("unexpected head sha");
    process.exit(1);
  }
  if (page > 1) {
    console.log(JSON.stringify({ total_count: 0, workflow_runs: [] }));
    process.exit(0);
  }
  const count = readCount();
  if (count === 1 && ${JSON.stringify(options.failSecondPoll === true)}) {
    console.error("simulated workflow runs failure");
    process.exit(1);
  }
  fs.writeFileSync(counterPath, String(count + 1));
  const jobs = snapshots[Math.min(count, snapshots.length - 1)] || [];
  const completed = jobs.every((entry) => entry.status === "completed");
  const failed = jobs.find((entry) => entry.conclusion && entry.conclusion !== "success" && entry.conclusion !== "skipped");
  const run = {
    id: 101,
    name: "CI",
    status: completed ? "completed" : "in_progress",
    conclusion: completed ? (failed ? failed.conclusion : "success") : null,
    html_url: "https://github.com/example/repo/actions/runs/101",
  };
  console.log(JSON.stringify({ total_count: jobs.length ? 1 : 0, workflow_runs: jobs.length ? [run] : [] }));
  process.exit(0);
}
const branchRulesMatch = endpoint.match(/^repos\\/example\\/repo\\/rules\\/branches\\/main\\?per_page=100&page=(\\d+)$/);
if (branchRulesMatch) {
  const page = Number(branchRulesMatch[1]);
  if (requiredRulesAlwaysFull) {
    console.log(JSON.stringify(Array.from({ length: 100 }, (_, index) => ({
      type: "deletion",
      ruleset_source_type: "Repository",
      ruleset_source: "example/repo",
      ruleset_id: page * 1000 + index,
    }))));
  } else {
    console.log(JSON.stringify(page === 1 ? requiredRules : []));
  }
  process.exit(0);
}
if (endpoint === "repos/example/repo/branches/main/protection/required_status_checks") {
  if (protectionRequiredChecks === null) {
    console.log(JSON.stringify({ message: "Branch not protected", status: "404" }));
    console.error("gh: Branch not protected (HTTP 404)");
    process.exit(1);
  }
  console.log(JSON.stringify({
    strict: false,
    contexts: [],
    checks: protectionRequiredChecks.map((entry) => ({
      context: entry.context,
      app_id: entry.appId ?? null,
    })),
  }));
  process.exit(0);
}
const checkRunsMatch = endpoint.match(/^repos\\/example\\/repo\\/commits\\/([0-9a-f]{40})\\/check-runs\\?per_page=100&page=(\\d+)$/);
if (checkRunsMatch) {
  if (checkRunsMatch[1] !== sha) {
    console.error("unexpected check-run head sha");
    process.exit(1);
  }
  const page = Number(checkRunsMatch[2]);
  console.log(JSON.stringify({
    total_count: requiredCheckRuns.length,
    check_runs: page === 1 ? requiredCheckRuns : [],
  }));
  process.exit(0);
}
const statusesMatch = endpoint.match(/^repos\\/example\\/repo\\/commits\\/([0-9a-f]{40})\\/statuses\\?per_page=100&page=(\\d+)$/);
if (statusesMatch) {
  if (statusesMatch[1] !== sha) {
    console.error("unexpected statuses head sha");
    process.exit(1);
  }
  const page = Number(statusesMatch[2]);
  console.log(JSON.stringify(page === 1 ? commitStatuses : []));
  process.exit(0);
}
const jobsMatch = endpoint.match(/^repos\\/example\\/repo\\/actions\\/runs\\/101\\/jobs\\?per_page=100&page=(\\d+)$/);
if (jobsMatch) {
  const page = Number(jobsMatch[1]);
  if (page > 1) {
    console.log(JSON.stringify({ total_count: 0, jobs: [] }));
    process.exit(0);
  }
  const count = Math.max(0, readCount() - 1);
  const jobs = snapshots[Math.min(count, snapshots.length - 1)] || [];
  console.log(JSON.stringify({ total_count: jobs.length, jobs }));
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
}

function fixtureRepo(
  snapshots: FakeJob[][],
  options: {
    failPull?: boolean;
    failSecondPoll?: boolean;
    headRef?: string;
    headSha?: string;
    merged?: boolean;
    state?: "open" | "closed";
    requiredRules?: unknown[];
    requiredRulesAlwaysFull?: boolean;
    protectionRequiredChecks?: Array<{ context: string; appId?: number }>;
    requiredCheckRuns?: FakeRequiredCheckRun[];
    commitStatuses?: FakeCommitStatus[];
  } = {},
) {
  const repo = createGitRepo();
  writeFactoryConfig(repo);
  const restore = installFakeGh(repo, { api: fakeWatchApi({ snapshots, ...options }) });
  return { repo, restore };
}

function createMergedIssueWorktree(
  repo: string,
  issueNumber: number,
  branch: string,
  mergeIntoMain = true,
): { headSha: string; worktreeDir: string } {
  git(repo, ["checkout", "-q", "-b", branch]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "issue work"]);
  const headSha = git(repo, ["rev-parse", branch]).trim();
  git(repo, ["checkout", "-q", "main"]);
  if (mergeIntoMain) git(repo, ["merge", "-q", "--no-ff", branch, "-m", "merge issue work"]);
  const worktreeDir = path.join(path.dirname(repo), `${path.basename(repo)}-wt-${issueNumber}`);
  git(repo, ["worktree", "add", "-q", worktreeDir, branch]);
  return { headSha, worktreeDir };
}

describe("sfactory pr watch integration", () => {
  test("reports successful terminal checks in the documented machine envelope", () => {
    const { repo, restore } = fixtureRepo([
      [job("ubuntu-latest / Node 24", "completed", "success")],
    ]);
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expectCliSuccess(result);
      const payload = parseCliJson<{
        schemaVersion: number;
        type: string;
        pr: number;
        headSha: string;
        status: string;
        conclusion: string;
        timedOut: boolean;
        elapsedSeconds: number;
        checksIncomplete: boolean;
        checks: Array<Record<string, unknown>>;
      }>(result);
      expect(payload.schemaVersion).toBe(1);
      expect(payload.type).toBe("sfactory.pr-watch");
      expect(payload.pr).toBe(55);
      expect(payload.headSha).toBe(HEAD_SHA);
      expect(payload.status).toBe("completed");
      expect(payload.conclusion).toBe("success");
      expect(payload.timedOut).toBe(false);
      expect(payload.checksIncomplete).toBe(false);
      expect(typeof payload.elapsedSeconds).toBe("number");
      expect(payload.checks).toHaveLength(1);
      expect(payload.checks[0]).toMatchObject({
        name: "ubuntu-latest / Node 24",
        workflowName: "CI",
        status: "completed",
        conclusion: "success",
        runId: 101,
        jobId: 202,
        url: "https://github.com/example/repo/actions/runs/101/job/202",
      });
    } finally {
      restore();
    }
  });

  test("compact detail prioritizes failing checks and keeps full detail explicitly available", () => {
    const jobs = [
      ...Array.from({ length: 29 }, (_, index) => job(`success-${index}`, "completed", "success")),
      job("failure-late", "completed", "failure"),
    ];
    const { repo, restore } = fixtureRepo([jobs], {
      requiredRules: [
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "external-required", integration_id: 4242 }],
          },
        },
      ],
      requiredCheckRuns: [
        {
          name: "external-required",
          status: "completed",
          conclusion: "failure",
          appId: 4242,
          appSlug: "external-ci",
        },
      ],
    });
    try {
      const result = runCli(["pr", "watch", "55", "--json", "--detail", "compact"], repo);
      expect(result.status).toBe(1);
      const compact = JSON.parse(result.stdout) as {
        detail: string;
        headSha: string;
        checkCount: number;
        checks: Array<{ name: string; conclusion: string }>;
        omittedCheckCount: number;
        checksIncomplete: boolean;
        requiredChecksIncomplete: boolean;
        requiredChecks: Array<Record<string, unknown>>;
        requiredCheckCounts: {
          byProvider: Record<string, number>;
          providerInspectable: { inspectable: number; notInspectable: number };
        };
      };
      expect(compact.detail).toBe("compact");
      expect(compact.headSha).toBe(HEAD_SHA);
      expect(compact.checkCount).toBe(30);
      expect(compact.checks.length).toBeLessThanOrEqual(20);
      expect(compact.checks[0]).toMatchObject({ name: "failure-late", conclusion: "failure" });
      expect(compact.omittedCheckCount).toBe(30 - compact.checks.length);
      expect(compact.checksIncomplete).toBe(false);
      expect(compact.requiredChecksIncomplete).toBe(false);
      expect(compact.requiredChecks).toEqual([
        expect.objectContaining({
          context: "external-required",
          provider: "external",
          providerInspectable: true,
        }),
      ]);
      expect(compact.requiredCheckCounts.byProvider).toEqual({ external: 1 });
      expect(compact.requiredCheckCounts.providerInspectable).toEqual({
        inspectable: 1,
        notInspectable: 0,
      });

      const fullResult = runCli(["pr", "watch", "55", "--json", "--detail", "full"], repo);
      expect(fullResult.status).toBe(1);
      const full = JSON.parse(fullResult.stdout) as { detail: string; checks: unknown[] };
      expect(full.detail).toBe("full");
      expect(full.checks).toHaveLength(30);
    } finally {
      restore();
    }
  });

  test("reports a failing required non-Actions check as indeterminate rather than Actions success", () => {
    const { repo, restore } = fixtureRepo(
      [[job("ubuntu-latest / Node 24", "completed", "success")]],
      {
        requiredRules: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [{ context: "external-required", integration_id: 4242 }],
            },
          },
        ],
        requiredCheckRuns: [
          {
            name: "external-required",
            status: "completed",
            conclusion: "failure",
            appId: 4242,
            appSlug: "external-ci",
          },
        ],
      },
    );
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        conclusion: string;
        requiredChecksIncomplete: boolean;
        requiredChecks: Array<Record<string, unknown>>;
      };
      expect(payload.conclusion).toBe("indeterminate");
      expect(payload.requiredChecksIncomplete).toBe(false);
      expect(payload.requiredChecks).toEqual([
        expect.objectContaining({
          context: "external-required",
          provider: "external",
          providerInspectable: true,
          status: "completed",
          conclusion: "failure",
        }),
      ]);
      const human = runCli(["pr", "watch", "55"], repo);
      expect(human.status).toBe(1);
      expect(human.stdout).toContain("external-required");
      expect(human.stdout).toContain("external");
    } finally {
      restore();
    }
  });

  test("preserves success when the only required check is an Actions check on the same head", () => {
    const { repo, restore } = fixtureRepo([[job("verify-complete", "completed", "success")]], {
      requiredRules: [
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "verify-complete", integration_id: 15368 }],
          },
        },
      ],
      requiredCheckRuns: [
        {
          name: "verify-complete",
          status: "completed",
          conclusion: "success",
          appId: 15368,
          appSlug: "github-actions",
        },
      ],
    });
    try {
      const payload = parseCliJson<{
        conclusion: string;
        requiredChecks: Array<Record<string, unknown>>;
      }>(runCli(["pr", "watch", "55", "--json"], repo));
      expect(payload.conclusion).toBe("success");
      expect(payload.requiredChecks).toEqual([
        expect.objectContaining({
          context: "verify-complete",
          provider: "github-actions",
          providerInspectable: true,
          status: "completed",
          conclusion: "success",
        }),
      ]);
    } finally {
      restore();
    }
  });

  test("does not treat a commit status as a required Actions check run", () => {
    const { repo, restore } = fixtureRepo(
      [[job("ubuntu-latest / Node 24", "completed", "success")]],
      {
        requiredRules: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [{ context: "verify-complete", integration_id: 15368 }],
            },
          },
        ],
        commitStatuses: [{ context: "verify-complete", state: "success" }],
      },
    );
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        conclusion: string;
        requiredChecks: Array<Record<string, unknown>>;
      };
      expect(payload.conclusion).toBe("indeterminate");
      expect(payload.requiredChecks).toEqual([
        expect.objectContaining({
          context: "verify-complete",
          provider: "github-actions",
          providerInspectable: false,
          status: "completed",
          conclusion: "success",
        }),
      ]);
    } finally {
      restore();
    }
  });

  test("reads classic branch protection required contexts and commit statuses", () => {
    const { repo, restore } = fixtureRepo(
      [[job("ubuntu-latest / Node 24", "completed", "success")]],
      {
        protectionRequiredChecks: [{ context: "legacy-external", appId: 777 }],
        commitStatuses: [
          {
            context: "legacy-external",
            state: "failure",
            url: "https://example.com/ci/legacy-external",
          },
        ],
      },
    );
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        conclusion: string;
        requiredChecks: Array<Record<string, unknown>>;
      };
      expect(payload.conclusion).toBe("indeterminate");
      expect(payload.requiredChecks).toEqual([
        expect.objectContaining({
          context: "legacy-external",
          provider: "external",
          status: "completed",
          conclusion: "failure",
          url: "https://example.com/ci/legacy-external",
        }),
      ]);
    } finally {
      restore();
    }
  });

  test("incomplete required-check rule pagination prevents success", () => {
    const { repo, restore } = fixtureRepo(
      [[job("ubuntu-latest / Node 24", "completed", "success")]],
      { requiredRulesAlwaysFull: true },
    );
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        conclusion: string;
        requiredChecksIncomplete: boolean;
      };
      expect(payload.conclusion).toBe("indeterminate");
      expect(payload.requiredChecksIncomplete).toBe(true);
    } finally {
      restore();
    }
  });

  test.each(["failure", "cancelled"] as const)(
    "exits nonzero with a typed machine result for %s checks",
    (conclusion) => {
      const { repo, restore } = fixtureRepo([
        [job("windows-latest / Node 24", "completed", conclusion)],
      ]);
      try {
        const result = runCli(["pr", "watch", "55", "--json"], repo);
        expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(1);
        expect(result.stderr).toBe("");
        const payload = JSON.parse(result.stdout) as Record<string, unknown>;
        expect(payload).toMatchObject({
          schemaVersion: 1,
          type: "sfactory.pr-watch",
          pr: 55,
          headSha: HEAD_SHA,
          status: "completed",
          conclusion,
          timedOut: false,
        });
      } finally {
        restore();
      }
    },
  );

  test("polls active checks until they succeed without skipping the requested interval", () => {
    const { repo, restore } = fixtureRepo([
      [job("ubuntu-latest / Node 24", "in_progress", null)],
      [job("ubuntu-latest / Node 24", "completed", "success")],
    ]);
    try {
      const result = runCli(
        ["pr", "watch", "55", "--json", "--timeout-seconds", "5", "--interval-seconds", "1"],
        repo,
      );
      expectCliSuccess(result);
      const payload = JSON.parse(result.stdout) as { conclusion: string; elapsedSeconds: number };
      expect(payload.conclusion).toBe("success");
      expect(payload.elapsedSeconds).toBeGreaterThanOrEqual(1);
      const runPolls = restore
        .invocations()
        .filter((entry) => entry.argv[0]?.startsWith("repos/example/repo/actions/runs?head_sha="));
      expect(runPolls).toHaveLength(2);
    } finally {
      restore();
    }
  });

  test("returns a typed timeout result when checks remain active", () => {
    const { repo, restore } = fixtureRepo([[job("ubuntu-latest / Node 24", "in_progress", null)]]);
    try {
      const result = runCli(
        ["pr", "watch", "55", "--json", "--timeout-seconds", "1", "--interval-seconds", "1"],
        repo,
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(payload).toMatchObject({
        type: "sfactory.pr-watch",
        status: "in_progress",
        conclusion: "indeterminate",
        timedOut: true,
      });
    } finally {
      restore();
    }
  });

  test("waits for initially missing checks on the original head SHA", () => {
    const { repo, restore } = fixtureRepo([[], [job("CI", "completed", "success")]]);
    try {
      const result = runCli(
        ["pr", "watch", "55", "--json", "--timeout-seconds", "5", "--interval-seconds", "1"],
        repo,
      );
      const payload = parseCliJson<{ headSha: string; conclusion: string; elapsedSeconds: number }>(
        result,
      );
      expect(payload).toMatchObject({ headSha: HEAD_SHA, conclusion: "success" });
      expect(payload.elapsedSeconds).toBeGreaterThanOrEqual(1);
      const endpoints = restore.invocations().map((entry) => entry.argv[0]);
      expect(
        endpoints.filter((endpoint) => endpoint === "repos/example/repo/pulls/55"),
      ).toHaveLength(1);
      expect(
        endpoints.filter((endpoint) => endpoint?.startsWith("repos/example/repo/actions/runs?")),
      ).toEqual(
        Array(2).fill(`repos/example/repo/actions/runs?head_sha=${HEAD_SHA}&per_page=100&page=1`),
      );
    } finally {
      restore();
    }
  });

  test("reports missing checks when the overall timeout is shorter than the startup grace", () => {
    const { repo, restore } = fixtureRepo([[]]);
    try {
      const result = runCli(
        ["pr", "watch", "55", "--json", "--timeout-seconds", "1", "--interval-seconds", "1"],
        repo,
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(payload).toMatchObject({
        type: "sfactory.pr-watch",
        status: "missing",
        conclusion: "indeterminate",
        timedOut: true,
      });
      const runPolls = restore
        .invocations()
        .filter((entry) => entry.argv[0]?.startsWith("repos/example/repo/actions/runs?head_sha="));
      expect(runPolls).toHaveLength(2);
    } finally {
      restore();
    }
  });

  test("surfaces an API error while waiting for initially missing checks", () => {
    const { repo, restore } = fixtureRepo([[]], { failSecondPoll: true });
    try {
      const result = runCli(
        ["pr", "watch", "55", "--json", "--timeout-seconds", "5", "--interval-seconds", "1"],
        repo,
      );
      expectCliJsonFailure(result, "GITHUB_API_ERROR");
    } finally {
      restore();
    }
  });

  test("omits a missing job URL rather than substituting the workflow run URL", () => {
    const { repo, restore } = fixtureRepo([
      [{ ...job("ubuntu-latest / Node 24", "completed", "success"), url: null }],
    ]);
    try {
      const payload = parseCliJson<{ conclusion: string; checks: Array<Record<string, unknown>> }>(
        runCli(["pr", "watch", "55", "--json"], repo),
      );
      expect(payload.conclusion).toBe("success");
      expect(payload.checks[0]).not.toHaveProperty("url");
    } finally {
      restore();
    }
  });

  test("treats skipped checks as compatible with an otherwise successful run", () => {
    const { repo, restore } = fixtureRepo([
      [
        job("ubuntu-latest / Node 24", "completed", "success"),
        job("optional", "completed", "skipped"),
      ],
    ]);
    try {
      const payload = parseCliJson<{ conclusion: string; checks: Array<{ conclusion: string }> }>(
        runCli(["pr", "watch", "55", "--json"], repo),
      );
      expect(payload.conclusion).toBe("success");
      expect(payload.checks.map((entry) => entry.conclusion)).toEqual(["skipped", "success"]);
    } finally {
      restore();
    }
  });

  test("does not treat an all-skipped run as successful verification evidence", () => {
    const { repo, restore } = fixtureRepo([[job("optional", "completed", "skipped")]]);
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(payload).toMatchObject({ status: "completed", conclusion: "skipped" });
    } finally {
      restore();
    }
  });

  test("rejects invalid timeout and interval values with typed JSON errors", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["pr", "watch", "55", "--json", "--timeout-seconds", "0"],
      ["pr", "watch", "55", "--json", "--timeout-seconds", "3601"],
      ["pr", "watch", "55", "--json", "--timeout-seconds", "abc"],
      ["pr", "watch", "55", "--json", "--interval-seconds", "0"],
      ["pr", "watch", "55", "--json", "--interval-seconds", "301"],
      ["pr", "watch", "55", "--json", "--interval-seconds", "abc"],
    ]) {
      const result = runCli(args, repo);
      expectCliJsonFailure(result, "INVALID_INPUT");
    }
  });

  test("rejects invalid PR numbers before invoking gh", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const input of ["0", "abc", "1.5"]) {
      const result = runCli(["pr", "watch", input, "--json"], repo);
      expectCliJsonFailure(result, "INVALID_INPUT");
    }
  });

  test("surfaces gh API failures as typed deterministic errors", () => {
    const { repo, restore } = fixtureRepo([], { failPull: true });
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expectCliJsonFailure(result, "GITHUB_API_ERROR");
    } finally {
      restore();
    }
  });

  test("merged successful PR includes read-only dry-run cleanup guidance without mutation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-ci-watch";
    const mergedWorktree = createMergedIssueWorktree(repo, 38, branch);
    const restore = installFakeGh(repo, {
      api: fakeWatchApi({
        snapshots: [[job("ubuntu-latest / Node 24", "completed", "success")]],
        headRef: branch,
        headSha: mergedWorktree.headSha,
        merged: true,
        state: "closed",
      }),
    });
    try {
      const result = runCli(["pr", "watch", "55", "--json"], repo);
      expectCliSuccess(result);
      const payload = parseCliJson<{
        conclusion: string;
        cleanupGuidance?: {
          issue: number;
          worktreePath: string;
          branch: string;
          headSha: string;
          command: string;
          dryRun: boolean;
          operatorMustRun: boolean;
          wouldDeleteBranch: string;
          plannedActions: string[];
        };
      }>(result);
      expect(payload.conclusion).toBe("success");
      expect(payload.cleanupGuidance).toMatchObject({
        issue: 38,
        worktreePath: mergedWorktree.worktreeDir,
        branch,
        headSha: mergedWorktree.headSha,
        command: `npx --yes sfactory@${packageVersion()} worktree clean 38 --dry-run --delete-branch`,
        dryRun: true,
        operatorMustRun: true,
        wouldDeleteBranch: branch,
      });
      expect(payload.cleanupGuidance?.plannedActions.join("\n")).toContain(
        `delete local branch ${branch} with -d`,
      );
      expect(existsSync(mergedWorktree.worktreeDir)).toBe(true);
      expect(() =>
        git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]),
      ).not.toThrow();
      expect(
        restore
          .invocations()
          .filter((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE")),
      ).toEqual([]);

      const human = runCli(["pr", "watch", "55"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("operator must run");
      expect(human.stdout).toContain(
        `npx --yes sfactory@${packageVersion()} worktree clean 38 --dry-run --delete-branch`,
      );
      expect(human.stdout).toContain(`Would delete branch (dry-run preview): ${branch}`);
    } finally {
      restore();
    }
  });

  test("closed-unmerged PRs do not emit branch cleanup guidance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-ci-watch";
    const mergedWorktree = createMergedIssueWorktree(repo, 38, branch);
    const restore = installFakeGh(repo, {
      api: fakeWatchApi({
        snapshots: [[job("ubuntu-latest / Node 24", "completed", "success")]],
        headRef: branch,
        headSha: mergedWorktree.headSha,
        merged: false,
        state: "closed",
      }),
    });
    try {
      const payload = parseCliJson<{ cleanupGuidance?: unknown }>(
        runCli(["pr", "watch", "55", "--json"], repo),
      );
      expect(payload).not.toHaveProperty("cleanupGuidance");
    } finally {
      restore();
    }
  });

  test("merged PR guidance is refused when the worktree head does not match the PR head", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-ci-watch";
    createMergedIssueWorktree(repo, 38, branch);
    const restore = installFakeGh(repo, {
      api: fakeWatchApi({
        snapshots: [[job("ubuntu-latest / Node 24", "completed", "success")]],
        headRef: branch,
        headSha: HEAD_SHA,
        merged: true,
        state: "closed",
      }),
    });
    try {
      const payload = parseCliJson<{ cleanupGuidance?: unknown }>(
        runCli(["pr", "watch", "55", "--json"], repo),
      );
      expect(payload).not.toHaveProperty("cleanupGuidance");
    } finally {
      restore();
    }
  });

  test("merged PR guidance supports squash-style ancestry only as a forced dry-run preview", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-ci-watch";
    const squashMerged = createMergedIssueWorktree(repo, 38, branch, false);
    const restore = installFakeGh(repo, {
      api: fakeWatchApi({
        snapshots: [[job("ubuntu-latest / Node 24", "completed", "success")]],
        headRef: branch,
        headSha: squashMerged.headSha,
        merged: true,
        state: "closed",
      }),
    });
    try {
      const payload = parseCliJson<{
        cleanupGuidance?: { command: string; wouldDeleteBranch: string };
      }>(runCli(["pr", "watch", "55", "--json"], repo));
      expect(payload.cleanupGuidance).toMatchObject({
        command: `npx --yes sfactory@${packageVersion()} worktree clean 38 --dry-run --delete-branch --force`,
        wouldDeleteBranch: branch,
      });
      expect(existsSync(squashMerged.worktreeDir)).toBe(true);
    } finally {
      restore();
    }
  });

  test("merged PR guidance is omitted for a dirty worktree even when ancestry requires force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-ci-watch";
    const squashMerged = createMergedIssueWorktree(repo, 38, branch, false);
    writeFileSync(path.join(squashMerged.worktreeDir, "operator-work.txt"), "do not discard\n");
    const restore = installFakeGh(repo, {
      api: fakeWatchApi({
        snapshots: [[job("ubuntu-latest / Node 24", "completed", "success")]],
        headRef: branch,
        headSha: squashMerged.headSha,
        merged: true,
        state: "closed",
      }),
    });
    try {
      const payload = parseCliJson<{ cleanupGuidance?: unknown }>(
        runCli(["pr", "watch", "55", "--json"], repo),
      );
      expect(payload).not.toHaveProperty("cleanupGuidance");
    } finally {
      restore();
    }
  });

  test("human output summarizes terminal failure evidence", () => {
    const { repo, restore } = fixtureRepo([
      [job("windows-latest / Node 24", "completed", "failure")],
    ]);
    try {
      const result = runCli(["pr", "watch", "55"], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("PR #55 CI watch: failure");
      expect(result.stdout).toContain("windows-latest / Node 24");
      expect(result.stdout).toContain("run 101");
      expect(result.stdout).toContain("job 202");
    } finally {
      restore();
    }
  });
});
