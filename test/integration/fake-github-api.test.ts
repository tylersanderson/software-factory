import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { loadConfig } from "../../src/core/config.js";
import { digestIssueSpec, evaluateIssueReadyBinding } from "../../src/core/issue-ready-binding.js";
import {
  FAKE_GITHUB_HEAD_SHA,
  GITHUB_ACTIONS_APP_ID,
  ISSUE_SPEC_DIGEST_TEST_VECTORS,
  fakeGitHubApi,
  fakeGitHubCollection,
  fakeReadyBindingComments,
  fakeRequiredStatusChecksRule,
} from "../helpers/fake-github-api.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import {
  cleanupTempDirs,
  createGitRepo,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function runGhApi(cwd: string, args: string[]): SpawnSyncReturns<string> {
  return spawnSync("gh", ["api", ...args], { cwd, encoding: "utf8" });
}

function expectGhSuccess(result: SpawnSyncReturns<string>): unknown {
  expect(result.error).toBeUndefined();
  expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
  return JSON.parse(result.stdout) as unknown;
}

describe("fake GitHub API harness", () => {
  test.each(ISSUE_SPEC_DIGEST_TEST_VECTORS)(
    "uses the fixed $name digest test vector",
    ({ title, body, digest }) => {
      expect(digestIssueSpec(title, body)).toBe(digest);
      const [comment] = fakeReadyBindingComments({
        state: "valid",
        issueNumber: 42,
        title,
        body,
        actorLogin: "human-operator",
        readyEventCreatedAt: "2026-01-01T00:00:00Z",
      });
      expect(comment?.body).toContain(digest);
    },
  );

  test.each([
    { fixtureState: "valid", expected: "matched" },
    { fixtureState: "missing", expected: "missing" },
    { fixtureState: "malformed", expected: "malformed" },
    { fixtureState: "stale", expected: "stale" },
    { fixtureState: "mismatch", expected: "mismatch" },
    { fixtureState: "unproven", expected: "unproven" },
  ] as const)("provides a $fixtureState ready-binding fixture", ({ fixtureState, expected }) => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["human-operator"],
        prExecutionMode: "host",
        strictCommandPolicy: true,
      },
    });
    const title = "fixture issue";
    const body = "approved specification";
    const readyEventCreatedAt = "2026-01-01T00:00:00Z";
    const comments = fakeReadyBindingComments({
      state: fixtureState,
      issueNumber: 42,
      title,
      body,
      actorLogin: "human-operator",
      readyEventCreatedAt,
    }).map((comment) => ({
      id: comment.id,
      body: comment.body,
      createdAt: comment.created_at,
      ...(comment.user?.login ? { authorLogin: comment.user.login } : {}),
    }));
    const status = evaluateIssueReadyBinding({
      config: loadConfig(repo),
      issueNumber: 42,
      title,
      body,
      readyEventCreatedAt,
      comments,
    });
    expect(status.state).toBe(expected);
  });

  test("generates endpoint logic from the statically checked dispatcher source", () => {
    const dispatcherSource = readFileSync(
      new URL("../helpers/fake-github-api-dispatcher.ts", import.meta.url),
      "utf8",
    );
    expect(dispatcherSource).toContain("export function fakeGitHubApiDispatcher");

    const script = fakeGitHubApi();
    expect(script).toContain("fakeGitHubApiDispatcher");
    expect(script).not.toContain('const repository = "example/repo";');
  });

  test("serves declarative endpoint state with strict pagination and read invocation recording", () => {
    const repo = createGitRepo();
    const files = Array.from({ length: 101 }, (_, index) => `src/file-${index}.ts`);
    const requiredRule = fakeRequiredStatusChecksRule([
      { context: "build", integrationId: GITHUB_ACTIONS_APP_ID },
    ]);
    const restore = installFakeGh(repo, {
      api: fakeGitHubApi({
        pulls: [
          {
            number: 55,
            title: "fixture pull request",
            body: "Closes #42",
            headRef: "feat/issue-42-example",
            author: "app/dependabot",
            files,
          },
        ],
        workflowRuns: [
          {
            id: 1001,
            name: "CI",
            headSha: FAKE_GITHUB_HEAD_SHA,
            status: "completed",
            conclusion: "success",
            url: "https://github.com/example/repo/actions/runs/1001",
          },
        ],
        workflowJobs: [
          {
            runId: 1001,
            jobs: [
              {
                id: 2001,
                run_id: 1001,
                name: "build",
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/example/repo/actions/runs/1001/job/2001",
              },
            ],
          },
        ],
        rulesets: [{ branch: "main", rules: [requiredRule] }],
        branchProtection: [
          {
            branch: "main",
            requiredStatusChecks: {
              strict: false,
              contexts: [],
              checks: [{ context: "build", app_id: GITHUB_ACTIONS_APP_ID }],
            },
          },
        ],
        checkRuns: [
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
        issues: [
          {
            number: 42,
            title: "fixture issue",
            body: "approved specification",
            labels: ["factory:in-review"],
            includeReadyBinding: true,
            events: [
              {
                event: "labeled",
                label: { name: "factory:ready" },
                actor: { login: "human-operator" },
                created_at: "2026-01-01T00:00:00Z",
              },
            ],
          },
        ],
      }),
    });
    try {
      const pull = expectGhSuccess(runGhApi(repo, ["repos/example/repo/pulls/55"])) as {
        head: { sha: string };
        changed_files: number;
      };
      expect(pull.changed_files).toBe(101);
      expect(pull.head.sha).toMatch(/^[0-9a-f]{40}$/);

      const page1 = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/pulls/55/files?per_page=100&page=1"]),
      ) as unknown[];
      const page2 = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/pulls/55/files?per_page=100&page=2"]),
      ) as unknown[];
      const page3 = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/pulls/55/files?per_page=100&page=3"]),
      ) as unknown[];
      expect(page1).toHaveLength(100);
      expect(page2).toHaveLength(1);
      expect(page3).toHaveLength(0);

      const headSha = pull.head.sha;
      const runs = expectGhSuccess(
        runGhApi(repo, [`repos/example/repo/actions/runs?head_sha=${headSha}&per_page=100&page=1`]),
      ) as { workflow_runs: unknown[] };
      expect(runs.workflow_runs).toHaveLength(1);
      const jobs = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/actions/runs/1001/jobs?per_page=100&page=1"]),
      ) as { jobs: Array<{ name: string }> };
      expect(jobs.jobs.map((job) => job.name)).toEqual(["build"]);

      const rules = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/rules/branches/main?per_page=100&page=1"]),
      ) as unknown[];
      expect(rules).toEqual([requiredRule]);
      const protection = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/branches/main/protection/required_status_checks"]),
      ) as { checks: Array<{ context: string }> };
      expect(protection.checks[0]?.context).toBe("build");
      const checkRuns = expectGhSuccess(
        runGhApi(repo, [`repos/example/repo/commits/${headSha}/check-runs?per_page=100&page=1`]),
      ) as { check_runs: Array<{ name: string; head_sha: string }> };
      expect(checkRuns.check_runs[0]).toMatchObject({ name: "build", head_sha: headSha });
      const statuses = expectGhSuccess(
        runGhApi(repo, [`repos/example/repo/commits/${headSha}/statuses?per_page=100&page=1`]),
      ) as Array<{ context: string; target_url: string }>;
      expect(statuses[0]?.context).toBe("build");
      expect(statuses[0]?.target_url).toContain("commit-status");

      const issue = expectGhSuccess(runGhApi(repo, ["repos/example/repo/issues/42"])) as {
        title: string;
      };
      expect(issue.title).toBe("fixture issue");
      const events = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/issues/42/events?per_page=100&page=1"]),
      ) as unknown[];
      expect(events).toHaveLength(1);
      const comments = expectGhSuccess(
        runGhApi(repo, ["repos/example/repo/issues/42/comments?per_page=100&page=1"]),
      ) as Array<{ body: string }>;
      expect(
        comments.some((comment) => comment.body.includes("sfactory:issue-ready-binding-v1")),
      ).toBe(true);

      const invocations = restore.invocations();
      expect(invocations.length).toBeGreaterThan(0);
      expect(invocations.every((entry) => entry.method === "GET" && !entry.mutation)).toBe(true);
      expect(invocations[0]?.argv).toEqual(["repos/example/repo/pulls/55"]);
    } finally {
      restore();
    }
  });

  test("models incomplete pagination explicitly without fixture-local endpoint regexes", () => {
    const repo = createGitRepo();
    const requiredRule = fakeRequiredStatusChecksRule([{ context: "build" }]);
    const restore = installFakeGh(repo, {
      api: fakeGitHubApi({
        rulesets: [
          {
            branch: "main",
            rules: fakeGitHubCollection([requiredRule], { alwaysFullPages: true }),
          },
        ],
      }),
    });
    try {
      for (const page of [1, 2]) {
        const rules = expectGhSuccess(
          runGhApi(repo, [`repos/example/repo/rules/branches/main?per_page=100&page=${page}`]),
        ) as unknown[];
        expect(rules).toHaveLength(100);
      }
    } finally {
      restore();
    }
  });

  test("requires explicit API state for custom PR handlers instead of guessing endpoint metadata", () => {
    const repo = createGitRepo();
    expect(() => installFakeGh(repo, { pr: "process.exit(1);" })).toThrow(
      /explicit shared fakeGitHubApi handler/,
    );
  });

  test.each([
    ["--method", "POST"],
    ["--method=POST"],
    ["-X", "POST"],
    ["-XPOST"],
    ["-f", "body=fixture comment"],
  ])("records mutation method spelling %# as a mutation", (...methodArgs) => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, {
      api: fakeGitHubApi({
        issues: [
          {
            number: 42,
            title: "fixture issue",
            labels: ["factory:ready"],
            includeReadyBinding: false,
          },
        ],
      }),
    });
    try {
      const usesFieldValue = methodArgs[0] === "-f";
      const args = [
        "repos/example/repo/issues/42/comments",
        ...methodArgs,
        ...(usesFieldValue ? [] : ["--field", "body=fixture comment"]),
      ];
      const result = runGhApi(repo, args);
      expect(result.error).toBeUndefined();
      expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
      const mutation = restore
        .invocations()
        .find((entry) => entry.argv[0] === "repos/example/repo/issues/42/comments");
      expect(mutation).toMatchObject({ method: "POST", mutation: true });
    } finally {
      restore();
    }
  });

  test("fails fast when generated PR file metadata is not parseable JSON", () => {
    expect(() => fakeGhPrHandler("dependabot/npm/x", "app/dependabot", "not-json")).toThrow(
      /filesJson/,
    );
  });

  test("keeps a declarative escape hatch for malformed or unusual endpoint responses", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, {
      api: fakeGitHubApi({
        endpointOverrides: [
          {
            endpoint: "repos/example/repo/pulls/55",
            stdout: "this is intentionally not json",
          },
        ],
      }),
    });
    try {
      const result = runGhApi(repo, ["repos/example/repo/pulls/55"]);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("this is intentionally not json\n");
    } finally {
      restore();
    }
  });

  test("records exact mutations and names forbidden mutation endpoints", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, {
      api: fakeGitHubApi({
        issues: [
          {
            number: 42,
            title: "fixture issue",
            labels: ["factory:ready"],
            includeReadyBinding: false,
          },
        ],
      }),
    });
    try {
      const commentArgs = [
        "repos/example/repo/issues/42/comments",
        "--method",
        "POST",
        "--field",
        "body=fixture comment",
      ];
      const created = expectGhSuccess(runGhApi(repo, commentArgs)) as { body: string };
      expect(created.body).toBe("fixture comment");
      const mutation = restore
        .invocations()
        .find((entry) => entry.argv[0] === "repos/example/repo/issues/42/comments");
      expect(mutation).toMatchObject({ method: "POST", mutation: true });
      expect(mutation?.argv).toEqual(commentArgs);

      const forbidden = runGhApi(repo, [
        "repos/example/repo/pulls/55",
        "--method",
        "POST",
        "--field",
        "title=mutated",
      ]);
      expect(forbidden.error).toBeUndefined();
      expect(forbidden.status).toBe(1);
      expect(forbidden.stderr).toContain("POST repos/example/repo/pulls/55");
    } finally {
      restore();
    }
  });
});
