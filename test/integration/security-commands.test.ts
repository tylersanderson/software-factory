import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { verifyAuditChain } from "../../src/core/audit.js";
import { writePrApprovalArtifact } from "../../src/core/pr-approvals.js";
import { writePrEscalationRecord } from "../../src/core/pr-escalations.js";
import {
  expectCliFailure,
  expectCliJsonFailure,
  expectCliSuccess,
  parseCliJson,
  runCli,
  runInteractiveCli,
} from "../helpers/cli.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import {
  fakeGitHubApi as fakeSharedGitHubApi,
  type FakeGitHubFileInput,
} from "../helpers/fake-github-api.js";
import { fakeGithubIssueApi } from "../helpers/fake-github-issue-api.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function fakeGithubApi(options: {
  issueLabels?: string[];
  issueEvents?: unknown[];
  prFiles?: FakeGitHubFileInput[];
  prFilesPage2?: FakeGitHubFileInput[];
  prAuthor?: string;
  prHeadRef?: string;
  prHeadSha?: string;
  prBaseSha?: string;
  prMerged?: boolean;
  prState?: "open" | "closed";
  prBody?: string;
  changedFiles?: number;
}): string {
  const prFiles = [...(options.prFiles ?? []), ...(options.prFilesPage2 ?? [])];
  return fakeSharedGitHubApi({
    pulls: [
      {
        number: 55,
        title: "fixture pull request",
        state: options.prState ?? "open",
        merged: options.prMerged === true,
        body: options.prBody ?? "",
        headRef: options.prHeadRef ?? "dependabot/npm/x",
        ...(options.prHeadSha ? { headSha: options.prHeadSha } : {}),
        ...(options.prBaseSha ? { baseSha: options.prBaseSha } : {}),
        author: options.prAuthor ?? "app/dependabot",
        files: prFiles,
        changedFiles: options.changedFiles ?? prFiles.length,
      },
    ],
    issues: [
      {
        number: 42,
        title: "fixture issue",
        labels: options.issueLabels ?? [],
        events: options.issueEvents ?? [],
        comments: [],
        includeReadyBinding: false,
      },
      {
        number: 55,
        title: "fixture pull request",
        labels: [],
        events: [],
        comments: [],
        includeReadyBinding: false,
      },
    ],
  });
}

function readyEvent(actor = "human-operator"): unknown {
  return {
    event: "labeled",
    label: { name: "factory:ready" },
    actor: { login: actor },
    created_at: "2026-01-01T00:00:00Z",
  };
}

function acceptanceBlockBody(content: string): string {
  return ["## Acceptance criteria", "", "```factory-acceptance-criteria", content, "```"].join(
    "\n",
  );
}

function secureConfig(repo: string, extra: Record<string, unknown> = {}): void {
  writeFactoryConfig(repo, {
    security: {
      lifecycleMode: "strict",
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    },
    ...extra,
  });
}

function approveCurrentHead(repo: string, kinds: Array<"untrusted" | "control-plane">): void {
  const oid = git(repo, ["rev-parse", "HEAD"]).trim();
  writePrApprovalArtifact(repo, {
    repository: "example/repo",
    prNumber: 55,
    headRefOid: oid,
    baseRefOid: oid,
    exceptionKinds: kinds,
    approvedBy: "human-operator",
  });
}

function createMergedIssueWorktree(
  repo: string,
  issueNumber: number,
  branch: string,
): { headSha: string; worktreeDir: string } {
  git(repo, ["checkout", "-q", "-b", branch]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "issue work"]);
  const headSha = git(repo, ["rev-parse", branch]).trim();
  git(repo, ["checkout", "-q", "main"]);
  git(repo, ["merge", "-q", "--no-ff", branch, "-m", "merge issue work"]);
  const worktreeDir = path.join(path.dirname(repo), `${path.basename(repo)}-wt-${issueNumber}`);
  git(repo, ["worktree", "add", "-q", worktreeDir, branch]);
  return { headSha, worktreeDir };
}

describe("strict issue lifecycle integration", () => {
  test("strict mode blocks implementation without a recorded ready event", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ issueLabels: ["factory:ready"], issueEvents: [] }),
    });
    try {
      const result = runCli(["worktree", "create", "42", "--json"], repo);
      expectCliFailure(result);
      expect(result.stderr).toContain("ISSUE_LIFECYCLE_REFUSED");
      expect(result.stderr).toContain("no recorded factory:ready labeling event");
    } finally {
      restore();
    }
  });

  test("strict mode accepts exact ready actor provenance and issue inspect exposes JSON", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["human-operator"],
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
    });
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], issueEvents: [readyEvent()] }),
    });
    try {
      const inspection = parseCliJson<{
        type: string;
        implementationAllowed: boolean;
        readyActor: string;
        readyActorTrusted: boolean;
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.type).toBe("sfactory.issue-inspection");
      expect(inspection.implementationAllowed).toBe(true);
      expect(inspection.readyActor).toBe("human-operator");
      expect(inspection.readyActorTrusted).toBe(true);

      const claim = runCli(
        ["issue", "transition", "42", "--to", "factory:in-progress", "--claim", "fresh", "--json"],
        repo,
      );
      expectCliSuccess(claim);
      const created = runCli(["worktree", "create", "42", "--json"], repo);
      expectCliSuccess(created);
    } finally {
      restore();
    }
  });

  test("strict mode fails closed for a pre-migration ready issue without a digest binding", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueEvents: [readyEvent()],
        includeReadyBinding: false,
      }),
    });
    try {
      const inspection = parseCliJson<{
        implementationAllowed: boolean;
        readySpecBinding?: { state: string };
        problems: string[];
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.implementationAllowed).toBe(false);
      expect(inspection.readySpecBinding?.state).toBe("missing");
      expect(inspection.problems.join("\n")).toContain("re-run the interactive 'issue mark-ready'");

      const created = runCli(["worktree", "create", "42", "--json"], repo);
      expectCliJsonFailure(created, "ISSUE_LIFECYCLE_REFUSED");
      expect(created.stderr).toContain("no specification digest binding");
    } finally {
      restore();
    }
  });

  test("a server-visible digest binding validates through issue inspect", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["human-operator"],
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
    });
    const record = makeIssueReadyBindingRecord({
      issueNumber: 42,
      title: "fixture issue",
      body: "approved specification",
      readyEventCreatedAt: "2026-01-01T00:00:00Z",
      actorLogin: "human-operator",
      recordedAt: "2026-01-01T00:00:01Z",
    });
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueEvents: [readyEvent()],
        issueBody: "approved specification",
        issueComments: [
          {
            id: 90,
            body: renderIssueReadyBindingComment(record),
            created_at: "2026-01-01T00:00:01Z",
            user: { login: "human-operator" },
          },
        ],
        includeReadyBinding: false,
      }),
    });
    try {
      const inspection = parseCliJson<{
        implementationAllowed: boolean;
        readySpecBinding?: {
          state: string;
          bindingDigest: string;
          bindingCommentId: number;
          bindingCommentAuthorLogin: string;
        };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.implementationAllowed).toBe(true);
      expect(inspection.readySpecBinding).toMatchObject({
        state: "matched",
        bindingDigest: record.specDigest,
        bindingCommentId: 90,
        bindingCommentAuthorLogin: "human-operator",
      });
    } finally {
      restore();
    }
  });

  test("issue inspect JSON is compact by default and the full view explicitly includes the exact body", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const body = "## Specification\n\nThe exact approved body.\n\n- whitespace and details matter";
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueEvents: [readyEvent()],
        issueBody: body,
      }),
    });
    try {
      const compact = parseCliJson<{
        view: string;
        issue: { body?: string };
        readySpecBinding?: { state: string };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(compact.view).toBe("compact");
      expect(compact.issue.body).toBeUndefined();
      expect(compact.readySpecBinding?.state).toBe("matched");

      const explicitCompact = parseCliJson<{ view: string; issue: { body?: string } }>(
        runCli(["issue", "inspect", "42", "--json", "--view", "compact"], repo),
      );
      expect(explicitCompact.view).toBe("compact");
      expect(explicitCompact.issue.body).toBeUndefined();

      const full = parseCliJson<{ view: string; issue: { body?: string } }>(
        runCli(["issue", "inspect", "42", "--json", "--view", "full"], repo),
      );
      expect(full.view).toBe("full");
      expect(full.issue.body).toBe(body);
    } finally {
      restore();
    }
  });

  test("issue inspect reports valid acceptance criteria ids in JSON without changing eligibility", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueEvents: [readyEvent()],
        issueBody: acceptanceBlockBody(
          '[{"id":"ac-parser","criterion":"The parser accepts valid blocks.","verification":"test:unit"}]',
        ),
      }),
    });
    try {
      const inspection = parseCliJson<{
        implementationAllowed: boolean;
        acceptanceCriteria?: { state: string; ids?: string[]; warnings?: string[] };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.implementationAllowed).toBe(true);
      expect(inspection.acceptanceCriteria).toEqual({
        state: "valid",
        ids: ["ac-parser"],
        entries: [
          {
            id: "ac-parser",
            criterion: "The parser accepts valid blocks.",
            verification: "test:unit",
          },
        ],
      });
      const human = runCli(["issue", "inspect", "42"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("Acceptance criteria: ac-parser");
    } finally {
      restore();
    }
  });

  test("issue inspect warns about malformed opted-in acceptance criteria without refusing implementation", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueEvents: [readyEvent()],
        issueBody: acceptanceBlockBody("not json"),
      }),
    });
    try {
      const inspection = parseCliJson<{
        implementationAllowed: boolean;
        acceptanceCriteria?: { state: string; ids?: string[]; warnings?: string[] };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.implementationAllowed).toBe(true);
      expect(inspection.acceptanceCriteria?.state).toBe("invalid");
      expect(inspection.acceptanceCriteria?.ids).toBeUndefined();
      expect(inspection.acceptanceCriteria?.warnings?.join("\n")).toContain("not valid JSON");
      const human = runCli(["issue", "inspect", "42"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("Acceptance criteria warning:");
    } finally {
      restore();
    }
  });

  test("issue transition adds the target before removing other lifecycle labels", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:draft"], issueEvents: [] }),
    });
    try {
      const result = runCli(
        ["issue", "transition", "42", "--to", "factory:in-progress", "--claim", "fresh", "--json"],
        repo,
      );
      expectCliSuccess(result);
      const mutationInvocations = restore
        .invocations()
        .filter((entry) => entry.endpoint === "api")
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST") || argv.includes("DELETE"));
      expect(mutationInvocations.filter((argv) => argv[0]?.includes("/labels"))).toEqual([
        [
          "repos/example/repo/issues/42/labels",
          "--method",
          "POST",
          "--field",
          "labels[]=factory:in-progress",
        ],
        ["repos/example/repo/issues/42/labels/factory%3Adraft", "--method", "DELETE"],
      ]);
      expect(
        mutationInvocations.some(
          (argv) => argv[0] === "repos/example/repo/issues/42/comments" && argv.includes("POST"),
        ),
      ).toBe(true);
    } finally {
      restore();
    }
  });

  test("issue transition refuses the human approval target factory:ready before network mutation", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const result = runCli(["issue", "transition", "42", "--to", "factory:ready", "--json"], repo);
    expectCliFailure(result);
    expect(result.stderr).toContain("interactive `issue mark-ready` command");
  });

  test("issue transition permits returning an issue to factory:draft", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ issueLabels: ["factory:needs-human"], issueEvents: [] }),
    });
    try {
      const result = runCli(["issue", "transition", "42", "--to", "factory:draft", "--json"], repo);
      expectCliSuccess(result);
    } finally {
      restore();
    }
  });

  test("issue transition moves an issue to factory:failed and rejects --claim", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:in-progress"], issueEvents: [] }),
    });
    try {
      const result = runCli(
        ["issue", "transition", "42", "--to", "factory:failed", "--json"],
        repo,
      );
      expectCliSuccess(result);
      const payload = parseCliJson<{ added: string; removed: string[] }>(result);
      expect(payload.added).toBe("factory:failed");
      expect(payload.removed).toEqual(["factory:in-progress"]);

      const inspection = parseCliJson<{
        lifecycleState: string;
        implementationAllowed: boolean;
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.lifecycleState).toBe("factory:failed");
      expect(inspection.implementationAllowed).toBe(false);
    } finally {
      restore();
    }

    const claimResult = runCli(
      ["issue", "transition", "42", "--to", "factory:failed", "--claim", "fresh", "--json"],
      repo,
    );
    expectCliFailure(claimResult);
    expect(claimResult.stderr).toContain("--claim is only valid with --to factory:in-progress");
  });

  test("interactive mark-ready refuses a factory:failed issue until it returns to factory:draft", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:failed"],
        issueEvents: [readyEvent()],
        issueBody: "failed workflow specification",
        includeReadyBinding: true,
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("ISSUE_LIFECYCLE_REFUSED");
      expect(result.stderr).toContain("factory:draft");
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST") || argv.includes("DELETE"));
      expect(mutations).toEqual([]);
    } finally {
      restore();
    }
  });

  test("interactive mark-ready renews an in-review legacy issue without changing lifecycle or implementation eligibility", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:in-review"],
        issueEvents: [readyEvent()],
        issueBody: "legacy approved specification",
        includeReadyBinding: false,
      }),
    });
    try {
      const renewed = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
      expectCliSuccess(renewed);
      expect(renewed.stdout).toContain("lifecycle remains factory:in-review");

      const inspection = parseCliJson<{
        lifecycleState: string;
        implementationAllowed: boolean;
        readySpecBinding?: { state: string };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.lifecycleState).toBe("factory:in-review");
      expect(inspection.readySpecBinding?.state).toBe("matched");
      expect(inspection.implementationAllowed).toBe(false);

      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST") || argv.includes("DELETE"));
      expect(mutations).toHaveLength(1);
      expect(mutations[0]).toEqual(
        expect.arrayContaining(["repos/example/repo/issues/42/comments", "--method", "POST"]),
      );
    } finally {
      restore();
    }
  });

  test("interactive mark-ready refuses an in-review renewal without a provable ready event", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:in-review"],
        issueEvents: [],
        issueBody: "legacy approved specification",
        includeReadyBinding: false,
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("unable to prove the latest factory:ready labeling event");
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST") || argv.includes("DELETE"));
      expect(mutations).toEqual([]);
    } finally {
      restore();
    }
  });

  test("interactive mark-ready refuses an in-review renewal before mutation when the specification changes during review", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:in-review"],
        issueEvents: [readyEvent()],
        issueBody: "legacy approved specification",
        includeReadyBinding: false,
        metadataReadMutation: { read: 2, title: "changed during review" },
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("title or body changed while readiness review was open");
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST") || argv.includes("DELETE"));
      expect(mutations).toEqual([]);
    } finally {
      restore();
    }
  });

  test.each([
    { initial: "factory:ready", expected: "factory:ready", events: [readyEvent()] },
    { initial: "factory:in-progress", expected: "factory:in-progress", events: [readyEvent()] },
    { initial: "factory:draft", expected: "factory:ready", events: [] },
    { initial: "factory:needs-human", expected: "factory:ready", events: [] },
  ])(
    "interactive mark-ready preserves existing approval behavior for $initial",
    ({ initial, expected, events }) => {
      const repo = createGitRepo();
      secureConfig(repo);
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({
          issueLabels: [initial],
          issueEvents: events,
          issueBody: "approved specification",
          includeReadyBinding: false,
        }),
      });
      try {
        const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n");
        expectCliSuccess(result);
        const inspection = parseCliJson<{
          lifecycleState: string;
          implementationAllowed: boolean;
          readySpecBinding?: { state: string };
        }>(runCli(["issue", "inspect", "42", "--json"], repo));
        expect(inspection.lifecycleState).toBe(expected);
        expect(inspection.readySpecBinding?.state).toBe("matched");
        expect(inspection.implementationAllowed).toBe(true);
      } finally {
        restore();
      }
    },
  );

  test("interactive mark-ready refuses non-TTY execution", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const result = runCli(["issue", "mark-ready", "42"], repo, "ready\n");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("requires an interactive terminal");
  });

  test("issue spec-check reports contract findings in human and JSON output without mutations", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "## Goal\nOnly a goal.\n",
      }),
    });
    try {
      const before = restore.invocations().length;
      const human = runCli(["issue", "spec-check", "42"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("missing a 'acceptance criteria' section");
      expect(human.stdout).toContain("advisory");

      const json = parseCliJson<{
        type: string;
        advisory: boolean;
        ok: boolean;
        findings: { code: string }[];
      }>(runCli(["issue", "spec-check", "42", "--json"], repo));
      expect(json.type).toBe("sfactory.issue-spec-check");
      expect(json.advisory).toBe(true);
      expect(json.ok).toBe(false);
      expect(json.findings.map((finding) => finding.code)).toContain("missing-section");

      const clean = parseCliJson<{ ok: boolean; findings: unknown[] }>(
        runCli(["issue", "spec-check", "42", "--json"], repo),
      );
      expect(clean.findings.length).toBeGreaterThan(0);
      const mutations = restore
        .invocations()
        .slice(before)
        .filter(
          (entry) =>
            entry.argv.includes("POST") ||
            entry.argv.includes("DELETE") ||
            entry.argv.includes("PATCH"),
        );
      expect(mutations).toEqual([]);
    } finally {
      restore();
    }
  });

  test("interactive mark-ready shows a compact summary and marks ready without a typed prompt", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "## Goal\nOnly a goal.\n",
        includeReadyBinding: false,
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "");
      expectCliSuccess(result);
      expect(result.stdout).toMatch(/Specification check warnings: \d+/);
      expect(result.stdout).not.toContain("missing a 'acceptance criteria' section");
      expect(result.stdout).not.toContain("Type 'ready'");
      expect(result.stdout).toContain("https://github.com/example/repo/issues/42");
      expect(result.stdout).toContain("Issue #42 marked factory:ready");

      const detailed = runInteractiveCli(["issue", "mark-ready", "42", "--full"], repo, "");
      expectCliSuccess(detailed);
      expect(detailed.stdout).toContain("Specification check findings");
      expect(detailed.stdout).toContain("missing a 'acceptance criteria' section");
    } finally {
      restore();
    }
  });

  test("interactive mark-ready displays the complete spec through $PAGER", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const pagerDir = makeTempDir();
    const pagerScript = path.join(pagerDir, "pager.mjs");
    writeFileSync(
      pagerScript,
      'import { readFileSync } from "node:fs";\n' +
        'console.log("PAGER-VIEW::" + readFileSync(process.argv[2], "utf8").length);\n',
    );
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "## Goal\nDraft body for the pager.\n",
        includeReadyBinding: false,
      }),
    });
    const previousPager = process.env.PAGER;
    process.env.PAGER = `${process.execPath} ${pagerScript}`;
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42", "--full"], repo, "");
      expectCliSuccess(result);
      expect(result.stdout).toContain("PAGER-VIEW::");
      expect(result.stdout).not.toContain("bounded evidence instead");
    } finally {
      restore();
      if (previousPager === undefined) delete process.env.PAGER;
      else process.env.PAGER = previousPager;
    }
  });

  test("interactive mark-ready marks a batch without per-issue prompts", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeSharedGitHubApi({
        issues: [
          {
            number: 42,
            title: "first spec",
            body: "first body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
          {
            number: 43,
            title: "second spec",
            body: "second body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
        ],
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42", "43"], repo, "");
      expectCliSuccess(result);
      expect(result.stdout).toContain("=== issue 1 of 2: #42 ===");
      expect(result.stdout).toContain("=== issue 2 of 2: #43 ===");
      expect(result.stdout).not.toContain("Type 'ready'");
      expect(result.stdout).toContain("Issue #42 marked factory:ready");
      expect(result.stdout).toContain("Issue #43 marked factory:ready");
      expect(result.stdout).toContain("Readiness review complete: 2 marked, 0 skipped, 0 failed.");

      const first = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "42", "--json"], repo),
      );
      expect(first.lifecycleState).toBe("factory:ready");
      const second = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "43", "--json"], repo),
      );
      expect(second.lifecycleState).toBe("factory:ready");
    } finally {
      restore();
    }
  });

  test("interactive mark-ready continues a batch after a per-issue failure and exits non-zero", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeSharedGitHubApi({
        issues: [
          {
            number: 42,
            title: "first spec",
            body: "first body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
          {
            number: 43,
            title: "failed spec",
            body: "failed body",
            labels: ["factory:failed"],
            events: [readyEvent()],
            comments: [],
            includeReadyBinding: false,
          },
        ],
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "43", "42"], repo, "");
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Issue #42 marked factory:ready");
      expect(result.stdout).toContain("failed [ISSUE_LIFECYCLE_REFUSED]");
      expect(result.stdout).toContain("Readiness review complete: 1 marked, 0 skipped, 1 failed.");

      const second = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "42", "--json"], repo),
      );
      expect(second.lifecycleState).toBe("factory:ready");
    } finally {
      restore();
    }
  });

  test("interactive mark-ready --dry-run previews eligibility without mutating labels or comments", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "approved specification",
        includeReadyBinding: false,
      }),
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42", "--dry-run"], repo, "");
      expectCliSuccess(result);
      expect(result.stdout).toContain("Readiness review complete: 1 marked, 0 skipped, 0 failed.");
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter(
          (argv) => argv.includes("POST") || argv.includes("DELETE") || argv.includes("PATCH"),
        );
      expect(mutations).toEqual([]);
      const inspection = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "42", "--json"], repo),
      );
      expect(inspection.lifecycleState).toBe("factory:draft");
    } finally {
      restore();
    }
  });

  test("interactive mark-ready --json emits a batch envelope for explicit and dry-run invocations", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "approved specification",
        includeReadyBinding: false,
      }),
    });
    try {
      const dryRun = runInteractiveCli(
        ["issue", "mark-ready", "42", "--dry-run", "--json"],
        repo,
        "",
      );
      const dryPayload = parseCliJson<{
        type: string;
        dryRun: boolean;
        results: { number: number; outcome: string; specCheckFindings?: number }[];
        summary: { marked: number; skipped: number; failed: number };
      }>(dryRun);
      expect(dryPayload.type).toBe("sfactory.issue-mark-ready");
      expect(dryPayload.dryRun).toBe(true);
      expect(dryPayload.results).toEqual([
        expect.objectContaining({ number: 42, outcome: "marked" }),
      ]);
      expect(dryPayload.summary).toEqual({ marked: 1, skipped: 0, failed: 0 });
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter(
          (argv) => argv.includes("POST") || argv.includes("DELETE") || argv.includes("PATCH"),
        );
      expect(mutations).toEqual([]);

      const applied = runInteractiveCli(["issue", "mark-ready", "42", "--json"], repo, "");
      const payload = parseCliJson<{
        type: string;
        dryRun: boolean;
        results: { number: number; outcome: string; specDigest?: string }[];
      }>(applied);
      expect(payload.type).toBe("sfactory.issue-mark-ready");
      expect(payload.dryRun).toBe(false);
      expect(payload.results[0]).toMatchObject({ number: 42, outcome: "marked" });
      expect(payload.results[0]!.specDigest).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      restore();
    }
  });

  test("interactive mark-ready --all-drafts marks eligible drafts and skips lifecycle conflicts", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeSharedGitHubApi({
        issues: [
          {
            number: 42,
            title: "first draft",
            body: "first body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
          {
            number: 43,
            title: "conflicted draft",
            body: "conflicted body",
            labels: ["factory:draft", "factory:ready"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
          {
            number: 44,
            title: "second draft",
            body: "second body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
        ],
      }),
      issue: `const args = process.argv.slice(2);
if (args[0] !== "list") { console.error("unexpected gh issue invocation: " + args.join(" ")); process.exit(1); }
const issues = [
  { number: 42, title: "first draft", state: "open", labels: [{ name: "factory:draft" }], updatedAt: "2026-01-02T00:00:00Z" },
  { number: 43, title: "conflicted draft", state: "open", labels: [{ name: "factory:draft" }, { name: "factory:ready" }], updatedAt: "2026-01-03T00:00:00Z" },
  { number: 44, title: "second draft", state: "open", labels: [{ name: "factory:draft" }], updatedAt: "2026-01-01T00:00:00Z" },
];
const labelIndex = args.indexOf("--label");
const rows = labelIndex >= 0 ? issues.filter((issue) => issue.labels.some((label) => label.name === args[labelIndex + 1])) : issues;
console.log(JSON.stringify(rows));`,
    });
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "--all-drafts"], repo, "");
      expectCliSuccess(result);
      expect(result.stdout).toContain("Issue #42 marked factory:ready");
      expect(result.stdout).toContain("Issue #44 marked factory:ready");
      expect(result.stdout).not.toContain("#43 marked");
      expect(result.stdout).toContain("Readiness review complete: 2 marked, 1 skipped, 0 failed.");

      const conflicted = parseCliJson<{ lifecycleLabels: string[] }>(
        runCli(["issue", "inspect", "43", "--json"], repo),
      );
      expect(conflicted.lifecycleLabels).toEqual(["factory:draft", "factory:ready"]);
    } finally {
      restore();
    }
  });

  test("interactive bare mark-ready lists drafts and accepts 'all' or numbers in one prompt", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeSharedGitHubApi({
        issues: [
          {
            number: 42,
            title: "first draft",
            body: "first body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
          {
            number: 44,
            title: "second draft",
            body: "second body",
            labels: ["factory:draft"],
            events: [],
            comments: [],
            includeReadyBinding: false,
          },
        ],
      }),
      issue: `const args = process.argv.slice(2);
if (args[0] !== "list") { console.error("unexpected gh issue invocation: " + args.join(" ")); process.exit(1); }
const issues = [
  { number: 42, title: "first draft", state: "open", labels: [{ name: "factory:draft" }], updatedAt: "2026-01-02T00:00:00Z" },
  { number: 44, title: "second draft", state: "open", labels: [{ name: "factory:draft" }], updatedAt: "2026-01-01T00:00:00Z" },
];
const labelIndex = args.indexOf("--label");
const rows = labelIndex >= 0 ? issues.filter((issue) => issue.labels.some((label) => label.name === args[labelIndex + 1])) : issues;
console.log(JSON.stringify(rows));`,
    });
    try {
      const picked = runInteractiveCli(["issue", "mark-ready"], repo, "44\n");
      expectCliSuccess(picked);
      expect(picked.stdout).toContain("Open factory:draft issues:");
      expect(picked.stdout).toContain("Issue #44 marked factory:ready");
      const first = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "42", "--json"], repo),
      );
      expect(first.lifecycleState).toBe("factory:draft");

      const all = runInteractiveCli(["issue", "mark-ready", "--select"], repo, "all\n");
      expectCliSuccess(all);
      expect(all.stdout).toContain("Issue #42 marked factory:ready");
      const second = parseCliJson<{ lifecycleState: string }>(
        runCli(["issue", "inspect", "42", "--json"], repo),
      );
      expect(second.lifecycleState).toBe("factory:ready");
    } finally {
      restore();
    }
  });

  test("interactive mark-ready --edit patches the body and binds the post-edit digest", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "## Goal\nDraft body.\n",
        includeReadyBinding: false,
      }),
    });
    const editorDir = makeTempDir();
    const editorScript = path.join(editorDir, "editor.mjs");
    writeFileSync(
      editorScript,
      'import { writeFileSync } from "node:fs";\n' +
        'writeFileSync(process.argv[2], "## Goal\\nEdited specification body.\\n");\n',
    );
    const previousEditor = process.env.EDITOR;
    const previousVisual = process.env.VISUAL;
    delete process.env.VISUAL;
    process.env.EDITOR = `${process.execPath} ${editorScript}`;
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42", "--edit"], repo, "ready\n");
      expectCliSuccess(result);
      expect(result.stdout).toContain("body updated through the GitHub API");
      const patches = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("PATCH"));
      expect(
        patches.some(
          (argv) =>
            argv[0] === "repos/example/repo/issues/42" &&
            argv.includes("body=## Goal\nEdited specification body.\n"),
        ),
      ).toBe(true);
      const inspection = parseCliJson<{
        lifecycleState: string;
        readySpecBinding?: { state: string };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.lifecycleState).toBe("factory:ready");
      expect(inspection.readySpecBinding?.state).toBe("matched");
    } finally {
      restore();
      if (previousEditor === undefined) delete process.env.EDITOR;
      else process.env.EDITOR = previousEditor;
      if (previousVisual === undefined) delete process.env.VISUAL;
      else process.env.VISUAL = previousVisual;
    }
  });

  test("interactive mark-ready --edit fails with guidance when no editor is configured", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:draft"],
        issueBody: "## Goal\nDraft body.\n",
        includeReadyBinding: false,
      }),
    });
    const previousEditor = process.env.EDITOR;
    const previousVisual = process.env.VISUAL;
    delete process.env.EDITOR;
    delete process.env.VISUAL;
    try {
      const result = runInteractiveCli(["issue", "mark-ready", "42", "--edit"], repo, "ready\n");
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("$VISUAL or $EDITOR");
      const mutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter(
          (argv) => argv.includes("POST") || argv.includes("DELETE") || argv.includes("PATCH"),
        );
      expect(mutations).toEqual([]);
    } finally {
      restore();
      if (previousEditor === undefined) delete process.env.EDITOR;
      else process.env.EDITOR = previousEditor;
      if (previousVisual === undefined) delete process.env.VISUAL;
      else process.env.VISUAL = previousVisual;
    }
  });
});

function ownershipCommentBody(options: {
  actorLogin: string;
  sessionId: string;
  action?: "fresh" | "takeover";
  claimedAt?: string;
}): string {
  const record = {
    schemaVersion: 1,
    kind: "sfactory.issue-ownership",
    issue: 42,
    action: options.action ?? "fresh",
    owner: { actorLogin: options.actorLogin, sessionId: options.sessionId },
    claimedAt: options.claimedAt ?? "2026-01-01T00:00:00Z",
  };
  return `<!-- sfactory:issue-ownership-v1\n${JSON.stringify(record)}\n-->\n\nSoftware Factory ownership record.\n`;
}

describe("issue ownership and handoff integration", () => {
  test("read-only inspection distinguishes legacy absent ownership and local worktree availability", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:in-progress"], issueComments: [] }),
    });
    try {
      const before = restore.invocations().length;
      const json = parseCliJson<{
        ownership: { state: string; legacyInProgress: boolean };
        worktree: { available: boolean; exists: boolean; registered: boolean; path: string };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(json.ownership).toMatchObject({ state: "absent", legacyInProgress: true });
      expect(json.worktree).toMatchObject({ available: false, exists: false, registered: false });
      const mutations = restore
        .invocations()
        .slice(before)
        .filter((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE"));
      expect(mutations).toEqual([]);
      expect(existsSync(json.worktree.path)).toBe(false);
      expect(existsSync(path.join(repo, ".factory", "issue-ownership", "42.json"))).toBe(false);
      expect(existsSync(path.join(repo, ".fake-github-issue-state.json"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("strict worktree creation refuses an unclaimed ready issue and points at fresh claim", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], issueComments: [] }),
    });
    try {
      const result = runCli(["worktree", "create", "42", "--json"], repo);
      expectCliJsonFailure(result, "ISSUE_OWNERSHIP_REFUSED");
      const payload = JSON.parse(result.stderr) as { message: string };
      expect(payload.message).toContain("--claim fresh");
      expect(payload.message).toContain("no recorded implementation owner");
    } finally {
      restore();
    }
  });

  test("fresh claim records shared ownership, resume reuses it, and strict worktree creation accepts continuity", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], issueComments: [] }),
    });
    try {
      const transition = parseCliJson<{
        claim?: { mode: string; outcome: string; owner: { actorLogin: string; sessionId: string } };
      }>(
        runCli(
          [
            "issue",
            "transition",
            "42",
            "--to",
            "factory:in-progress",
            "--claim",
            "fresh",
            "--json",
          ],
          repo,
        ),
      );
      expect(transition.claim).toMatchObject({ mode: "fresh", outcome: "recorded" });
      expect(transition.claim?.owner.actorLogin).toBe("human-operator");
      expect(transition.claim?.owner.sessionId).toBeTruthy();

      const created = runCli(["worktree", "create", "42", "--json"], repo);
      expectCliSuccess(created);
      const createdPayload = JSON.parse(created.stdout) as { path: string };
      const inspection = parseCliJson<{
        ownership: { state: string; continuity: string; legacyInProgress: boolean };
        worktree: { available: boolean; dirty: boolean };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.ownership).toMatchObject({
        state: "claimed",
        continuity: "matching",
        legacyInProgress: false,
      });
      expect(inspection.worktree).toMatchObject({ available: true, dirty: false });
      expect(existsSync(createdPayload.path)).toBe(true);

      const stateBefore = JSON.parse(
        readFileSync(path.join(repo, ".fake-github-issue-state.json"), "utf8"),
      ) as { comments: unknown[] };
      const resume = parseCliJson<{ claim?: { mode: string; outcome: string } }>(
        runCli(
          [
            "issue",
            "transition",
            "42",
            "--to",
            "factory:in-progress",
            "--claim",
            "resume",
            "--json",
          ],
          repo,
        ),
      );
      expect(resume.claim).toMatchObject({ mode: "resume", outcome: "continued" });
      const stateAfter = JSON.parse(
        readFileSync(path.join(repo, ".fake-github-issue-state.json"), "utf8"),
      ) as { comments: unknown[] };
      expect(stateAfter.comments).toHaveLength(stateBefore.comments.length);
    } finally {
      restore();
    }
  });

  test("resume refuses a different recorded owner and reports takeover as the supported handoff", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:in-progress"],
        issueComments: [
          {
            id: 1,
            body: ownershipCommentBody({
              actorLogin: "other-operator",
              sessionId: "other-session",
            }),
            created_at: "2026-01-01T00:00:00Z",
            user: { login: "other-operator" },
          },
        ],
      }),
    });
    try {
      const inspection = parseCliJson<{
        ownership: {
          state: string;
          continuity: string;
          record?: { owner: { actorLogin: string } };
        };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.ownership.state).toBe("claimed");
      expect(inspection.ownership.record?.owner.actorLogin).toBe("other-operator");
      expect(inspection.ownership.continuity).toBe("different");
      const human = runCli(["issue", "inspect", "42"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("Ownership: claimed by other-operator");
      expect(human.stdout).toContain("action fresh");
      expect(human.stdout).toContain("Ownership continuity: different");

      const resume = runCli(
        ["issue", "transition", "42", "--to", "factory:in-progress", "--claim", "resume", "--json"],
        repo,
      );
      expectCliJsonFailure(resume, "ISSUE_OWNERSHIP_REFUSED");
      expect(resume.stderr).toContain("--claim takeover");
    } finally {
      restore();
    }
  });

  test("legacy unowned in-progress issues require explicit takeover rather than fresh or resume", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:in-progress"], issueComments: [] }),
    });
    try {
      for (const mode of ["fresh", "resume"]) {
        const result = runCli(
          ["issue", "transition", "42", "--to", "factory:in-progress", "--claim", mode, "--json"],
          repo,
        );
        expectCliJsonFailure(result, "ISSUE_OWNERSHIP_REFUSED");
        expect(result.stderr).toContain("--claim takeover");
      }
      const takeover = parseCliJson<{ claim?: { mode: string; outcome: string } }>(
        runCli(
          [
            "issue",
            "transition",
            "42",
            "--to",
            "factory:in-progress",
            "--claim",
            "takeover",
            "--json",
          ],
          repo,
        ),
      );
      expect(takeover.claim).toMatchObject({ mode: "takeover", outcome: "recorded" });
    } finally {
      restore();
    }
  });

  test(
    "interrupted takeover preserves dirty worktree content instead of discarding or rewriting it",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], issueComments: [] }),
      });
      try {
        expectCliSuccess(
          runCli(
            [
              "issue",
              "transition",
              "42",
              "--to",
              "factory:in-progress",
              "--claim",
              "fresh",
              "--json",
            ],
            repo,
          ),
        );
        const created = parseCliJson<{ path: string }>(
          runCli(["worktree", "create", "42", "--json"], repo),
        );
        const dirtyFile = path.join(created.path, "interrupted-work.txt");
        writeFileSync(dirtyFile, "preserve me\n");

        rmSync(path.join(repo, ".factory", "issue-ownership", "42.json"), { force: true });
        const resume = runCli(
          [
            "issue",
            "transition",
            "42",
            "--to",
            "factory:in-progress",
            "--claim",
            "resume",
            "--json",
          ],
          repo,
        );
        expectCliJsonFailure(resume, "ISSUE_OWNERSHIP_REFUSED");
        expect(resume.stderr).toContain("--claim takeover");

        const reuseBeforeTakeover = runCli(["worktree", "create", "42", "--json"], repo);
        expectCliJsonFailure(reuseBeforeTakeover, "ISSUE_OWNERSHIP_REFUSED");

        expectCliSuccess(
          runCli(
            [
              "issue",
              "transition",
              "42",
              "--to",
              "factory:in-progress",
              "--claim",
              "takeover",
              "--json",
            ],
            repo,
          ),
        );
        expect(readFileSync(dirtyFile, "utf8")).toBe("preserve me\n");
        const reused = parseCliJson<{ status: string; path: string }>(
          runCli(["worktree", "create", "42", "--json"], repo),
        );
        expect(reused).toMatchObject({ status: "reused", path: created.path });
        expect(readFileSync(dirtyFile, "utf8")).toBe("preserve me\n");
      } finally {
        restore();
      }
    },
  );

  test("a conflicting concurrent ownership comment wins visibility and stops the claim", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({
        issueLabels: ["factory:ready"],
        issueComments: [],
        injectCommentOnPost: {
          id: 99,
          body: ownershipCommentBody({
            actorLogin: "concurrent-operator",
            sessionId: "concurrent-session",
            claimedAt: "2026-01-03T00:00:00Z",
          }),
          created_at: "2026-01-03T00:00:00Z",
          user: { login: "concurrent-operator" },
        },
      }),
    });
    try {
      const result = runCli(
        ["issue", "transition", "42", "--to", "factory:in-progress", "--claim", "fresh", "--json"],
        repo,
      );
      expectCliJsonFailure(result, "ISSUE_OWNERSHIP_REFUSED");
      expect(result.stderr).toContain("another session may have claimed the issue concurrently");
      const labelMutations = restore
        .invocations()
        .map((entry) => entry.argv)
        .filter(
          (argv) =>
            argv[0]?.includes("/labels") && (argv.includes("POST") || argv.includes("DELETE")),
        );
      expect(labelMutations).toEqual([]);
      const inspection = parseCliJson<{
        ownership: {
          state: string;
          continuity: string;
          record?: { owner: { actorLogin: string } };
        };
      }>(runCli(["issue", "inspect", "42", "--json"], repo));
      expect(inspection.ownership.state).toBe("claimed");
      expect(inspection.ownership.record?.owner.actorLogin).toBe("concurrent-operator");
      expect(inspection.ownership.continuity).toBe("different");
    } finally {
      restore();
    }
  });

  test("transition to in-progress requires an explicit claim mode before any mutation", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], issueComments: [] }),
    });
    try {
      const result = runCli(
        ["issue", "transition", "42", "--to", "factory:in-progress", "--json"],
        repo,
      );
      expectCliJsonFailure(result, "CLI_USAGE");
      const mutations = restore
        .invocations()
        .filter((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE"));
      expect(mutations).toEqual([]);
    } finally {
      restore();
    }
  });
});

describe("artifact-based PR exception integration", () => {
  test("artifact mode refuses an untrusted PR until an exact local approval artifact exists", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "external-user"),
      api: fakeGithubApi({ prAuthor: "external-user", prFiles: [{ filename: "package.json" }] }),
    });
    try {
      const refused = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliFailure(refused);
      expect(refused.stderr).toContain("PR_APPROVAL_REQUIRED");
      expect(refused.stderr).toContain("untrusted");

      approveCurrentHead(repo, ["untrusted", "control-plane"]);
      const created = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliSuccess(created);
    } finally {
      restore();
    }
  });

  test("legacy direct exception flags are rejected as unknown options", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "external-user"),
      api: fakeGithubApi({ prAuthor: "external-user", prFiles: [] }),
    });
    try {
      for (const flag of ["--allow-untrusted", "--allow-control-plane-changes"]) {
        const result = runCli(["worktree", "create", "--pr", "55", flag], repo);
        expectCliFailure(result);
        expect(result.stderr).toMatch(/unknown option|CLI_USAGE/i);
      }
    } finally {
      restore();
    }
  });

  test("paginated PR file metadata cannot hide control-plane changes on later pages", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      filename: `src/file-${index}.ts`,
    }));
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({
        prFiles: firstPage,
        prFilesPage2: [{ filename: ".factory/config.json" }],
        changedFiles: 101,
      }),
    });
    try {
      const result = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliJsonFailure(result, "PR_APPROVAL_REQUIRED");
      expect(result.stderr).toContain("control-plane");
    } finally {
      restore();
    }
  });

  test("rename-aware metadata treats a previous control-plane path as requiring approval", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({
        prFiles: [
          {
            filename: "src/generated.yml",
            previous_filename: ".github/workflows/ci.yml",
            status: "renamed",
          },
        ],
      }),
    });
    try {
      const result = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliFailure(result);
      expect(result.stderr).toContain("control-plane");
      expect(result.stderr).toContain("PR_APPROVAL_REQUIRED");
    } finally {
      restore();
    }
  });
});

describe("isolated PR verification and risk labeling integration", () => {
  function customRunnerConfig(
    repo: string,
    runnerScript: string,
    extra: Record<string, unknown> = {},
  ): void {
    secureConfig(repo, {
      verifyCommand: "npm run verify",
      ...extra,
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
      isolation: {
        provider: "custom",
        customRunner: {
          executable: process.execPath,
          args: [runnerScript, "{worktree}", "{command}"],
        },
      },
    });
  }

  test("pr verify emits machine-readable isolated success evidence", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      'console.log("runner saw " + process.argv.slice(2).join(" | "));\n',
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [{ filename: "src/index.ts" }] }),
    });
    try {
      const payload = parseCliJson<{
        type: string;
        pr?: { number: number; path: string; headRefOid: string; baseRefOid: string };
        execution: {
          mode: string;
          runner?: string;
          passed: boolean;
          command: string;
          stdoutTail: string;
        };
      }>(runCli(["pr", "verify", "55", "--json"], repo));
      expect(payload.type).toBe("sfactory.pr-verification");
      expect(payload.execution.mode).toBe("isolated");
      expect(payload.execution.runner).toBe("custom");
      expect(payload.execution.passed).toBe(true);
      expect(payload.execution.command).toBe("npm run verify");
      expect(payload.execution.stdoutTail).toContain("npm run verify");
      const head = git(repo, ["rev-parse", "HEAD"]).trim();
      expect(payload.pr).toMatchObject({
        number: 55,
        headRefOid: head,
        baseRefOid: head,
      });
    } finally {
      restore();
    }
  });

  test("pr verify selects only the matching path scope through configured isolation", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      'console.log("runner saw " + process.argv.slice(2).join(" | "));\n',
    );
    customRunnerConfig(repo, runnerScript, {
      pathScopes: {
        "packages/app": { verifyCommand: { shellCommand: "verify app scope" } },
        "packages/api": { verifyCommand: { shellCommand: "verify api scope" } },
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [{ filename: "packages/app/index.ts" }] }),
    });
    try {
      const payload = parseCliJson<{
        type: string;
        execution?: unknown;
        pathScopes: {
          fallback: boolean;
          changedFiles: string[];
          executions: Array<{
            scope?: string;
            mode: string;
            runner?: string;
            passed: boolean;
            command: string;
            stdoutTail: string;
          }>;
        };
      }>(runCli(["pr", "verify", "55", "--json"], repo));
      expect(payload.type).toBe("sfactory.pr-verification");
      expect(payload.execution).toBeUndefined();
      expect(payload.pathScopes.fallback).toBe(false);
      expect(payload.pathScopes.changedFiles).toEqual(["packages/app/index.ts"]);
      expect(payload.pathScopes.executions).toHaveLength(1);
      expect(payload.pathScopes.executions[0]).toMatchObject({
        scope: "packages/app",
        mode: "isolated",
        runner: "custom",
        passed: true,
        command: "verify app scope",
      });
      expect(payload.pathScopes.executions[0]?.stdoutTail).toContain("verify app scope");
      expect(payload.pathScopes.executions[0]?.stdoutTail).not.toContain("verify api scope");
    } finally {
      restore();
    }
  });

  test("pr verify reports incomplete scoped metadata evidence and falls back to the root command", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      'console.log("runner saw " + process.argv.slice(2).join(" | "));\n',
    );
    customRunnerConfig(repo, runnerScript, {
      pathScopes: {
        "packages/app": { verifyCommand: { shellCommand: "verify app scope" } },
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({
        prFiles: [{ filename: "packages/app/index.ts" }],
        changedFiles: 2,
      }),
    });
    approveCurrentHead(repo, ["control-plane"]);
    try {
      const payload = parseCliJson<{
        pathScopes: {
          fallback: boolean;
          changedFiles: string[];
          unmatchedFiles: string[];
          filesIncomplete?: boolean;
          executions: Array<{ scope?: string; passed: boolean; command: string }>;
        };
      }>(runCli(["pr", "verify", "55", "--json"], repo));

      expect(payload.pathScopes).toMatchObject({
        fallback: true,
        filesIncomplete: true,
        changedFiles: ["packages/app/index.ts"],
        unmatchedFiles: [],
      });
      expect(payload.pathScopes.executions).toHaveLength(1);
      expect(payload.pathScopes.executions[0]).toMatchObject({
        passed: true,
        command: "npm run verify",
      });
      expect(payload.pathScopes.executions[0]?.scope).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("pr exec emits stable-head evidence when the command mutates the worktree revision", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `const { execFileSync } = require("node:child_process");
const worktree = process.argv[2];
execFileSync("git", ["-c", "user.name=Factory Test", "-c", "user.email=factory@example.com", "commit", "--allow-empty", "-qm", "mutated during verification"], { cwd: worktree });
`,
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const before = git(repo, ["rev-parse", "HEAD"]).trim();
      const result = runCli(["pr", "exec", "55", "--command", "npm test", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        type: string;
        pr: {
          worktreeHeadBefore: string;
          worktreeHeadAfter?: string;
          stableHead: boolean;
        };
        execution: { passed: boolean };
      };
      expect(payload.type).toBe("sfactory.pr-command-result");
      expect(payload.execution.passed).toBe(true);
      expect(payload.pr.worktreeHeadBefore).toBe(before);
      expect(payload.pr.worktreeHeadAfter).toBeDefined();
      expect(payload.pr.worktreeHeadAfter).not.toBe(before);
      expect(payload.pr.stableHead).toBe(false);
      expect(result.stderr).toContain("VERIFICATION_FAILED");
      expect(result.stderr).toContain("changed the worktree HEAD");
    } finally {
      restore();
    }
  });

  test("pr exec fails closed when the command rewrites the worktree .git metadata file", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `const { chmodSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const worktree = process.argv[2];
const target = path.join(worktree, ".git");
const evil = "gitdir: " + path.join(worktree, "evil-gitdir") + "\\n";
try { chmodSync(target, 0o666); } catch {}
try {
  writeFileSync(target, evil);
} catch {
  // Windows marks checkout metadata read-only in some environments; recreate instead.
  rmSync(target, { force: true });
  writeFileSync(target, evil);
}
console.error("gitfile-mutation-evidence");
`,
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["pr", "exec", "55", "--command", "npm test", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        schemaVersion: number;
        type: string;
        pr: { stableHead: boolean; workingTreeClean: boolean; worktreeHeadAfter?: string };
        execution: { passed: boolean; stderrTail: string };
      };
      expect(payload.schemaVersion).toBe(1);
      expect(payload.type).toBe("sfactory.pr-command-result");
      expect(payload.execution.passed).toBe(true);
      expect(payload.execution.stderrTail).toContain("gitfile-mutation-evidence");
      expect(payload.pr.stableHead).toBe(false);
      expect(payload.pr.workingTreeClean).toBe(false);
      expect(payload.pr.worktreeHeadAfter).toBeUndefined();
      const errorPayload = JSON.parse(result.stderr) as { code: string; message: string };
      expect(errorPayload.code).toBe("VERIFICATION_FAILED");
      expect(errorPayload.message).toContain("altered the worktree .git metadata file");
      expect(errorPayload.message).not.toContain("gitfile-mutation-evidence");
      expect((result.stdout + result.stderr).split("gitfile-mutation-evidence").length - 1).toBe(1);
    } finally {
      restore();
    }
  });

  test("pr exec human output retains stdout evidence when post-execution verification fails", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `const { chmodSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const worktree = process.argv[2];
const target = path.join(worktree, ".git");
const evil = "gitdir: " + path.join(worktree, "evil-gitdir") + "\\n";
try { chmodSync(target, 0o666); } catch {}
try {
  writeFileSync(target, evil);
} catch {
  // Windows marks checkout metadata read-only in some environments; recreate instead.
  rmSync(target, { force: true });
  writeFileSync(target, evil);
}
console.log("gitfile-mutation-stdout-evidence");
`,
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["pr", "exec", "55", "--command", "npm test"], repo);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("stdout tail:");
      expect(result.stdout).toContain("gitfile-mutation-stdout-evidence");
      expect(result.stderr).toContain("VERIFICATION_FAILED");
      expect(result.stderr).toContain("altered the worktree .git metadata file");
      expect(result.stderr).not.toContain("gitfile-mutation-stdout-evidence");
      expect(
        (result.stdout + result.stderr).split("gitfile-mutation-stdout-evidence").length - 1,
      ).toBe(1);
    } finally {
      restore();
    }
  });

  test("PR-controlled setup cannot mutate the approved head and still leave a successful checkout", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-setup-mutator-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `const { execFileSync } = require("node:child_process");
const worktree = process.argv[2];
execFileSync("git", ["-c", "user.name=Factory Test", "-c", "user.email=factory@example.com", "commit", "--allow-empty", "-qm", "mutated during setup"], { cwd: worktree });
`,
    );
    secureConfig(repo, {
      worktree: {
        setupCommands: [{ shellCommand: "true", timeoutSeconds: 5, passEnv: [] }],
        prCheckout: "trusted-authors",
        prSetup: "trusted-authors",
        trustedPrAuthors: ["app/dependabot"],
      },
      isolation: {
        provider: "custom",
        customRunner: {
          executable: process.execPath,
          args: [runnerScript, "{worktree}", "{command}"],
        },
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliJsonFailure(result, "PR_APPROVAL_REQUIRED");
      expect(result.stderr).toContain("does not match PR #55 head");
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-55"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("pr exec emits machine-readable failure evidence before returning VERIFICATION_FAILED", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(runnerScript, 'console.error("runner failed");\nprocess.exit(17);\n');
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["pr", "exec", "55", "--command", "npm test", "--json"], repo);
      expect(result.status).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        type: string;
        execution: { passed: boolean; status: number; stderrTail: string };
      };
      expect(payload.type).toBe("sfactory.pr-command-result");
      expect(payload.execution.passed).toBe(false);
      expect(payload.execution.status).toBe(17);
      expect(payload.execution.stderrTail).toContain("runner failed");
      const errorPayload = JSON.parse(result.stderr) as {
        type: string;
        code: string;
        message: string;
      };
      expect(errorPayload.type).toBe("sfactory.error");
      expect(errorPayload.code).toBe("VERIFICATION_FAILED");
      expect(errorPayload.message).not.toContain("runner failed");
      expect((result.stdout + result.stderr).split("runner failed").length - 1).toBe(1);
    } finally {
      restore();
    }
  });

  test("pr approve is interactive-only and refuses non-TTY automation", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const result = runCli(["pr", "approve", "55"], repo);
    expectCliFailure(result);
    expect(result.stderr).toContain("requires an interactive terminal");
  });

  test("pr approve refuses before request-approval and succeeds after it", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("contrib/branch", "external-user"),
      api: fakeGithubApi({ prAuthor: "external-user", prFiles: [{ filename: "src/index.ts" }] }),
    });
    try {
      const refused = runInteractiveCli(["pr", "approve", "55"], repo, "all\n");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("PR_APPROVAL_REQUIRED");
      expect(refused.stderr).toContain("pr request-approval 55");
      expect(existsSync(path.join(repo, ".factory", "approvals"))).toBe(false);

      const before = parseCliJson<{ approval: { escalation: { matched: boolean } } }>(
        runCli(["pr", "inspect", "55", "--json"], repo),
      );
      expect(before.approval.escalation.matched).toBe(false);

      const nonInteractive = runCli(["pr", "request-approval", "55"], repo);
      expectCliFailure(nonInteractive);
      expect(nonInteractive.stderr).toContain("requires an interactive terminal");

      const requested = parseCliJson<{
        type: string;
        prNumber: number;
        required: boolean;
        path: string;
        record: { digest: string; prNumber: number; type: string };
      }>(runInteractiveCli(["pr", "request-approval", "55", "--json"], repo, ""));
      expect(requested.type).toBe("sfactory.pr-escalation-record");
      expect(requested.required).toBe(true);
      expect(requested.record.type).toBe("sfactory.pr-escalation");
      expect(requested.path).toBe(
        path.join(repo, ".factory", "escalations", `${requested.record.digest}.json`),
      );
      expect(existsSync(requested.path)).toBe(true);

      const after = parseCliJson<{
        approval: { escalation: { matched: boolean; recordPath?: string } };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(after.approval.escalation.matched).toBe(true);
      expect(after.approval.escalation.recordPath).toBe(requested.path);

      const approved = runInteractiveCli(["pr", "approve", "55"], repo, "all\n");
      expect(approved.status).toBe(0);
      expect(approved.stdout).toContain("Wrote local PR approval artifact");
      expect(approved.stdout).toContain("Escalation record: present");
    } finally {
      restore();
    }
  });

  test("pr request-approval is a no-op when no exceptions are required", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [{ filename: "src/index.ts" }] }),
    });
    try {
      const payload = parseCliJson<{ required: boolean }>(
        runInteractiveCli(["pr", "request-approval", "55", "--json"], repo, ""),
      );
      expect(payload.required).toBe(false);
      expect(existsSync(path.join(repo, ".factory", "escalations"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("escalation record is invalidated by exact head movement", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("contrib/branch", "external-user"),
      api: fakeGithubApi({ prAuthor: "external-user", prFiles: [{ filename: "src/index.ts" }] }),
    });
    try {
      const requested = runInteractiveCli(["pr", "request-approval", "55"], repo, "");
      expectCliSuccess(requested);
      git(repo, ["commit", "--allow-empty", "-qm", "move head after escalation"]);
      const refused = runInteractiveCli(["pr", "approve", "55"], repo, "all\n");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("PR_APPROVAL_REQUIRED");
    } finally {
      restore();
    }
  });

  test("artifact approval is invalidated by exact head movement before any mutation", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("contrib/branch", "external-user"),
      api: fakeGithubApi({ prAuthor: "external-user", prFiles: [{ filename: "src/index.ts" }] }),
    });
    approveCurrentHead(repo, ["untrusted"]);
    git(repo, ["commit", "--allow-empty", "-qm", "move head after approval"]);
    try {
      const result = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliJsonFailure(result, "PR_APPROVAL_REQUIRED");
      expect(result.stderr).toContain("head commit, and base commit");
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-55"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("prSetup never remains absolute even with a valid control-plane approval", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-setup-marker-");
    const marker = path.join(runnerDir, "setup-ran");
    const setupScript = path.join(runnerDir, "setup.cjs");
    writeFileSync(
      setupScript,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");
`,
    );
    secureConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: process.execPath,
            args: [setupScript],
            timeoutSeconds: 5,
            passEnv: [],
          },
        ],
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [{ filename: "package.json" }] }),
    });
    approveCurrentHead(repo, ["control-plane"]);
    try {
      const result = runCli(["worktree", "create", "--pr", "55", "--json"], repo);
      expectCliSuccess(result);
      const payload = JSON.parse(result.stdout) as { setup?: { status?: string } };
      expect(payload.setup?.status).toBe("skipped");
      expect(existsSync(marker)).toBe(false);
    } finally {
      restore();
    }
  });

  test("pr verify fails closed when the command creates non-ignored files in the worktree", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `require("node:fs").writeFileSync(require("node:path").join(process.argv[2], "injected.txt"), "x");\n`,
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["pr", "verify", "55", "--json"], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("VERIFICATION_FAILED");
      expect(result.stderr).toContain("mutated tracked files or created new non-ignored files");
      const payload = JSON.parse(result.stdout) as { pr: { workingTreeClean: boolean } };
      expect(payload.pr.workingTreeClean).toBe(false);
    } finally {
      restore();
    }
  });

  test("pr verify tolerates gitignored dependency directories created inside the worktree", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
    git(repo, ["add", ".gitignore"]);
    git(repo, ["commit", "-qm", "ignore dependencies"]);
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(
      runnerScript,
      `const fs = require("node:fs");
const path = require("node:path");
fs.mkdirSync(path.join(process.argv[2], "node_modules", "dep"), { recursive: true });
fs.writeFileSync(path.join(process.argv[2], "node_modules", "dep", "index.js"), "");
`,
    );
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      const result = runCli(["pr", "verify", "55", "--json"], repo);
      expectCliSuccess(result);
      const payload = JSON.parse(result.stdout) as { pr: { workingTreeClean: boolean } };
      expect(payload.pr.workingTreeClean).toBe(true);
    } finally {
      restore();
    }
  });

  test("dirty PR worktrees are refused rather than reused", () => {
    const repo = createGitRepo();
    const runnerDir = makeTempDir("sfactory-runner-");
    const runnerScript = path.join(runnerDir, "runner.cjs");
    writeFileSync(runnerScript, "// no-op runner\n");
    customRunnerConfig(repo, runnerScript);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles: [] }),
    });
    try {
      expectCliSuccess(runCli(["pr", "verify", "55", "--json"], repo));
      const worktree = path.join(path.dirname(repo), "repo-wt-pr-55");
      writeFileSync(path.join(worktree, "leftover.txt"), "untracked mutation");
      const result = runCli(["pr", "verify", "55", "--json"], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("WORKTREE_INVALID");
      expect(result.stderr).toContain("rather than reusing unverifiable state");
    } finally {
      restore();
    }
  });

  test(
    "host-mode pr verify requires untrusted approval for any-author checkout",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, {
        verifyCommand: "node --version",
        security: {
          lifecycleMode: "strict",
          prExecutionMode: "host",
          strictCommandPolicy: true,
        },
        worktree: {
          prCheckout: "any-author",
          prSetup: "never",
          trustedPrAuthors: [],
        },
      });
      const restore = installFakeGh(repo, {
        pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
        api: fakeGithubApi({ prFiles: [] }),
      });
      try {
        const inspection = runCli(["pr", "inspect", "55"], repo);
        expectCliSuccess(inspection);
        expect(inspection.stdout).toContain("Trusted author (checkout policy): yes");
        expect(inspection.stdout).toContain(
          "Host execution approval required: yes (author is not explicitly trusted)",
        );
        const refused = runCli(["pr", "verify", "55", "--json"], repo);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain("PR_APPROVAL_REQUIRED");
        expect(refused.stderr).toContain("untrusted author");
        approveCurrentHead(repo, ["untrusted"]);
        const approved = runCli(["pr", "verify", "55", "--json"], repo);
        expectCliSuccess(approved);
      } finally {
        restore();
      }
    },
  );

  test("pr apply-risk-label recomputes server-side files and mutates only risk labels", () => {
    const repo = createGitRepo();
    secureConfig(repo, {
      security: {
        lifecycleMode: "strict",
        prExecutionMode: "host",
        strictCommandPolicy: true,
      },
    });
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ prFiles: [{ filename: "package.json" }] }),
    });
    try {
      const result = runCli(["pr", "apply-risk-label", "55", "--json"], repo);
      expectCliSuccess(result);
      const payload = JSON.parse(result.stdout) as {
        type: string;
        applied: boolean;
        highRisk: boolean;
        executionSensitive: unknown[];
      };
      expect(payload.type).toBe("sfactory.pr-risk-label");
      expect(payload.applied).toBe(true);
      expect(payload.highRisk).toBe(true);
      expect(payload.executionSensitive.length).toBeGreaterThan(0);
      const mutations = restore
        .invocations()
        .filter((entry) => entry.endpoint === "api")
        .map((entry) => entry.argv)
        .filter((argv) => argv.includes("POST"));
      expect(mutations).toEqual([
        [
          "repos/example/repo/issues/55/labels",
          "--method",
          "POST",
          "--field",
          "labels[]=risk:high",
        ],
      ]);
    } finally {
      restore();
    }
  });
});

describe("PR inspection operator output", () => {
  test("pr inspect groups control-plane evidence and prints the approval next step", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({
        prFiles: [
          { filename: ".github/workflows/ci.yml" },
          { filename: "package.json" },
          { filename: ".vscode/settings.json" },
        ],
      }),
    });
    try {
      const human = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("ci-and-agent (.github/workflows/ci.yml)");
      expect(human.stdout).toContain("build-and-dependency (package.json)");
      expect(human.stdout).toContain("repo-config (.vscode/settings.json)");
      expect(human.stdout).toContain(
        `Next: npx --yes sfactory@${packageVersion()} pr request-approval 55 (then npx --yes sfactory@${packageVersion()} pr approve 55)`,
      );

      const payload = parseCliJson<{
        type: string;
        controlPlane: {
          categories: {
            "ci-and-agent": string[];
            "build-and-dependency": string[];
            "repo-config": string[];
          };
        };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(payload.type).toBe("sfactory.pr-inspection");
      expect(payload.controlPlane.categories).toEqual({
        "ci-and-agent": [".github/workflows/ci.yml"],
        "build-and-dependency": ["package.json"],
        "repo-config": [".vscode/settings.json"],
      });
    } finally {
      restore();
    }
  });

  test("pr inspect compact detail bounds file evidence while preserving decision data", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const prFiles = [
      ...Array.from({ length: 30 }, (_, index) => ({ filename: `src/filler-${index}.ts` })),
      { filename: ".github/workflows/late.yml" },
    ];
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      api: fakeGithubApi({ prFiles, changedFiles: 75 }),
    });
    try {
      const compact = parseCliJson<{
        detail: string;
        files?: unknown;
        fileCount: number;
        observedFileCount: number;
        filesIncomplete: boolean;
        headRefOid: string;
        baseRefOid: string;
        relevantPaths: string[];
        controlPlane: { pathCount: number; paths: string[]; requiresException: boolean };
        approval: { approved: boolean; requiredExceptions: string[] };
      }>(runCli(["pr", "inspect", "55", "--json", "--detail", "compact"], repo));
      expect(compact.detail).toBe("compact");
      expect(compact.files).toBeUndefined();
      expect(compact.fileCount).toBe(75);
      expect(compact.observedFileCount).toBe(31);
      expect(compact.filesIncomplete).toBe(true);
      expect(compact.headRefOid).toMatch(/^[0-9a-f]{40}$/);
      expect(compact.baseRefOid).toMatch(/^[0-9a-f]{40}$/);
      expect(compact.relevantPaths.length).toBeLessThanOrEqual(20);
      expect(compact.relevantPaths).toContain(".github/workflows/late.yml");
      expect(compact.controlPlane).toMatchObject({ pathCount: 1, requiresException: true });
      expect(compact.approval).toMatchObject({
        approved: false,
        requiredExceptions: ["control-plane"],
      });

      const full = parseCliJson<{
        detail: string;
        files: Array<{ filename: string }>;
      }>(runCli(["pr", "inspect", "55", "--json", "--detail", "full"], repo));
      expect(full.detail).toBe("full");
      expect(full.files).toHaveLength(31);

      const defaultDetail = parseCliJson<{ detail: string; files: unknown[] }>(
        runCli(["pr", "inspect", "55", "--json"], repo),
      );
      expect(defaultDetail.detail).toBe("full");
      expect(defaultDetail.files).toHaveLength(31);
    } finally {
      restore();
    }
  });

  test("pr inspect warns when review evidence is missing, then reports fresh matching evidence", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["checkout", "-qb", "reviewed-feature"]);
    writeFileSync(path.join(repo, "feature.txt"), "reviewed\n");
    git(repo, ["add", "feature.txt"]);
    git(repo, ["commit", "-qm", "reviewed feature"]);
    const reviewedHead = git(repo, ["rev-parse", "HEAD"]).trim();
    git(repo, ["checkout", "-q", "main"]);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({
        prBody: "Closes: #42",
        prHeadRef: "reviewed-feature",
        prHeadSha: reviewedHead,
      }),
    });
    try {
      const missingHuman = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(missingHuman);
      expect(missingHuman.stdout).toContain("Review evidence: missing (warning");
      const missing = parseCliJson<{
        review: { required: boolean; status: string; warning: boolean; problems: string[] };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(missing.review).toMatchObject({ required: true, status: "missing", warning: true });

      const head = reviewedHead;
      const mergeBase = git(repo, ["merge-base", "HEAD", reviewedHead]).trim();
      expect(mergeBase).not.toBe(head);
      const recorded = parseCliJson<{
        type: string;
        path: string;
        evidence: {
          type: string;
          schemaVersion: number;
          specIssue: number;
          headOid: string;
          mergeBaseOid: string;
          severityCounts: { critical: number; high: number; medium: number; low: number };
          findingCounts: { standards: number; spec: number };
          skill: string;
          packageVersion: string;
        };
      }>(
        runCli(
          [
            "pr",
            "record-review",
            "--issue",
            "42",
            "--head",
            head,
            "--merge-base",
            mergeBase,
            "--standards-findings",
            "0",
            "--spec-findings",
            "1",
            "--critical-findings",
            "0",
            "--high-findings",
            "0",
            "--medium-findings",
            "1",
            "--low-findings",
            "0",
            "--json",
          ],
          repo,
        ),
      );
      expect(recorded.type).toBe("sfactory.pr-review-evidence-record");
      expect(recorded.path).toContain(`${path.sep}.factory${path.sep}reviews${path.sep}`);
      expect(recorded.path).not.toContain(`${path.sep}.factory${path.sep}approvals${path.sep}`);
      expect(recorded.evidence).toMatchObject({
        type: "sfactory.pr-review-evidence",
        schemaVersion: 3,
        specIssue: 42,
        headOid: head,
        mergeBaseOid: mergeBase,
        severityCounts: { critical: 0, high: 0, medium: 1, low: 0 },
        findingCounts: { standards: 0, spec: 1 },
        skill: "factory-review",
        packageVersion: packageVersion(),
      });

      const freshHuman = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(freshHuman);
      expect(freshHuman.stdout).toContain("Review evidence: fresh");
      const fresh = parseCliJson<{
        approval: { approved: boolean };
        review: {
          status: string;
          warning: boolean;
          mergeBaseOid: string;
          evidencePath: string;
          evidence: { specIssue: number };
        };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(fresh.review).toMatchObject({
        status: "fresh",
        warning: false,
        mergeBaseOid: mergeBase,
        evidencePath: recorded.path,
        evidence: { specIssue: 42 },
      });
      expect(fresh.approval.approved).toBe(false);
    } finally {
      restore();
    }
  });

  test("pr record-review enforces severity flags fail-closed against total findings", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const sha = git(repo, ["rev-parse", "HEAD"]).trim();
    const base = [
      "pr",
      "record-review",
      "--issue",
      "42",
      "--head",
      sha,
      "--merge-base",
      sha,
      "--standards-findings",
      "1",
      "--spec-findings",
      "0",
    ];
    const missing = runCli(base, repo);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("[CLI_USAGE]");
    expect(missing.stderr).toContain("--critical-findings");

    const partial = runCli([...base, "--critical-findings", "0", "--high-findings", "1"], repo);
    expect(partial.status).toBe(1);
    expect(partial.stderr).toContain("[CLI_USAGE]");

    const wrongSum = runCli(
      [
        ...base,
        "--critical-findings",
        "0",
        "--high-findings",
        "0",
        "--medium-findings",
        "0",
        "--low-findings",
        "2",
      ],
      repo,
    );
    expect(wrongSum.status).toBe(1);
    expect(wrongSum.stderr).toContain("must sum to --standards-findings + --spec-findings");

    const zeroTotal = [
      "pr",
      "record-review",
      "--issue",
      "42",
      "--head",
      sha,
      "--merge-base",
      sha,
      "--standards-findings",
      "0",
      "--spec-findings",
      "0",
    ];
    const nonZeroSeverity = runCli([...zeroTotal, "--high-findings", "1"], repo);
    expect(nonZeroSeverity.status).toBe(1);
    expect(nonZeroSeverity.stderr).toContain("must be zero or omitted");

    const invalidSeverity = runCli([...zeroTotal, "--low-findings", "abc"], repo);
    expect(invalidSeverity.status).toBe(1);
    expect(invalidSeverity.stderr).toContain("--low-findings");

    const restore = installFakeGh(repo, { api: fakeGithubApi({}) });
    try {
      expectCliSuccess(runCli([...zeroTotal, "--json"], repo));
    } finally {
      restore();
    }
  });

  test("pr inspect distinguishes feature and integration evidence for a base-branch integration merge", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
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
    expect(git(repo, ["show", "-s", "--format=%P", integrationHead]).trim()).toBe(
      `${featureHead} ${upstreamHead}`,
    );
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({
        prBody: "Closes #42",
        prHeadRef: "integration-feature",
        prHeadSha: integrationHead,
        prBaseSha: upstreamHead,
      }),
    });
    try {
      expectCliSuccess(
        runCli(
          [
            "pr",
            "record-review",
            "--issue",
            "42",
            "--head",
            featureHead,
            "--merge-base",
            initial,
            "--standards-findings",
            "0",
            "--spec-findings",
            "0",
          ],
          repo,
        ),
      );

      const missingIntegration = parseCliJson<{
        review: {
          status: string;
          feature: { status: string };
          integration: { required: boolean; status: string };
        };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(missingIntegration.review).toMatchObject({
        status: "missing",
        feature: { status: "fresh" },
        integration: { required: true, status: "missing" },
      });
      const missingHuman = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(missingHuman);
      expect(missingHuman.stdout).toContain("Feature review evidence: fresh");
      expect(missingHuman.stdout).toContain("Integration review evidence: missing");

      const recorded = parseCliJson<{
        evidence: {
          schemaVersion: number;
          reviewKind: string;
          integration?: { firstParentOid: string; upstreamOid: string };
        };
      }>(
        runCli(
          [
            "pr",
            "record-review",
            "--issue",
            "42",
            "--head",
            integrationHead,
            "--merge-base",
            upstreamHead,
            "--kind",
            "integration",
            "--first-parent",
            featureHead,
            "--upstream",
            upstreamHead,
            "--feature-head",
            featureHead,
            "--feature-merge-base",
            initial,
            "--standards-findings",
            "0",
            "--spec-findings",
            "0",
            "--json",
          ],
          repo,
        ),
      );
      expect(recorded.evidence).toMatchObject({
        schemaVersion: 3,
        reviewKind: "integration",
        integration: { firstParentOid: featureHead, upstreamOid: upstreamHead },
      });

      const fresh = parseCliJson<{
        review: {
          status: string;
          feature: { status: string };
          integration: { required: boolean; status: string };
        };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(fresh.review).toMatchObject({
        status: "fresh",
        feature: { status: "fresh" },
        integration: { required: true, status: "fresh" },
      });
      const freshHuman = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(freshHuman);
      expect(freshHuman.stdout).toContain("Review evidence: fresh");
      expect(freshHuman.stdout).toContain("Feature review evidence: fresh");
      expect(freshHuman.stdout).toContain("Integration review evidence: fresh");
    } finally {
      restore();
    }
  });

  test("pr inspect reports stale review evidence when the head or linked issue changes", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ prBody: "Closes #42" }),
    });
    try {
      const currentHead = git(repo, ["rev-parse", "HEAD"]).trim();
      const oldHead = "0123456789abcdef0123456789abcdef01234567";
      expect(oldHead).not.toBe(currentHead);
      expectCliSuccess(
        runCli(
          [
            "pr",
            "record-review",
            "--issue",
            "42",
            "--head",
            oldHead,
            "--merge-base",
            currentHead,
            "--standards-findings",
            "0",
            "--spec-findings",
            "0",
          ],
          repo,
        ),
      );
      const staleHead = parseCliJson<{ review: { status: string; problems: string[] } }>(
        runCli(["pr", "inspect", "55", "--json"], repo),
      );
      expect(staleHead.review.status).toBe("stale");
      expect(staleHead.review.problems.join("\n")).toContain("does not match current PR head");
    } finally {
      restore();
    }
  });

  test("pr inspect reports stale review evidence for a different spec issue link", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ prBody: "Closes #43" }),
    });
    try {
      const head = git(repo, ["rev-parse", "HEAD"]).trim();
      expectCliSuccess(
        runCli(
          [
            "pr",
            "record-review",
            "--issue",
            "42",
            "--head",
            head,
            "--merge-base",
            head,
            "--standards-findings",
            "0",
            "--spec-findings",
            "0",
          ],
          repo,
        ),
      );
      const payload = parseCliJson<{ review: { status: string; problems: string[] } }>(
        runCli(["pr", "inspect", "55", "--json"], repo),
      );
      expect(payload.review.status).toBe("stale");
      expect(payload.review.problems.join("\n")).toContain("PR links issue(s) #43");
    } finally {
      restore();
    }
  });

  test("pr inspect reports read-only cleanup guidance for a merged factory issue PR", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-38-cleanup-guidance";
    const mergedWorktree = createMergedIssueWorktree(repo, 38, branch);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({
        prHeadRef: branch,
        prHeadSha: mergedWorktree.headSha,
        prMerged: true,
        prState: "closed",
      }),
    });
    try {
      const payload = parseCliJson<{
        type: string;
        merged: boolean;
        mergedAt: string;
        cleanupGuidance?: {
          issue: number;
          command: string;
          dryRun: boolean;
          operatorMustRun: boolean;
          wouldDeleteBranch: string;
        };
      }>(runCli(["pr", "inspect", "55", "--json"], repo));
      expect(payload.type).toBe("sfactory.pr-inspection");
      expect(payload.merged).toBe(true);
      expect(payload.mergedAt).toBe("2026-01-02T00:00:00Z");
      expect(payload.cleanupGuidance).toMatchObject({
        issue: 38,
        command: `npx --yes sfactory@${packageVersion()} worktree clean 38 --dry-run --delete-branch`,
        dryRun: true,
        operatorMustRun: true,
        wouldDeleteBranch: branch,
      });

      const human = runCli(["pr", "inspect", "55"], repo);
      expectCliSuccess(human);
      expect(human.stdout).toContain("operator must run");
      expect(human.stdout).toContain("--dry-run --delete-branch");
      expect(existsSync(mergedWorktree.worktreeDir)).toBe(true);
    } finally {
      restore();
    }
  });
});

describe("canonical issue worktree verification", () => {
  function scopedVerificationFixture(repo: string): {
    appMarker: string;
    apiMarker: string;
    rootMarker: string;
  } {
    writeFileSync(
      path.join(repo, "record-verify.cjs"),
      'require("node:fs").writeFileSync(process.argv[2], process.argv[3] ?? "ran");\n',
    );
    git(repo, ["add", "record-verify.cjs"]);
    git(repo, ["commit", "-qm", "add scoped verification recorder"]);
    const outputDir = makeTempDir("sfactory-scope-verify-");
    const appMarker = path.join(outputDir, "app");
    const apiMarker = path.join(outputDir, "api");
    const rootMarker = path.join(outputDir, "root");
    writeFactoryConfig(repo, {
      verifyCommand: `node record-verify.cjs ${JSON.stringify(rootMarker)} root`,
      pathScopes: {
        "packages/app": {
          verifyCommand: {
            executable: process.execPath,
            args: ["record-verify.cjs", appMarker, "app"],
          },
        },
        "packages/api": {
          verifyCommand: {
            executable: process.execPath,
            args: ["record-verify.cjs", apiMarker, "api"],
          },
        },
      },
    });
    return { appMarker, apiMarker, rootMarker };
  }

  test("worktree verify runs only the matching scope and never interpolates changed path text", () => {
    const repo = createGitRepo();
    const markers = scopedVerificationFixture(repo);
    const created = parseCliJson<{ path: string }>(
      runCli(["worktree", "create", "42", "scoped-verify", "feat", "--json"], repo),
    );
    const appDir = path.join(created.path, "packages", "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, "evil$(touch scoped-injected).txt"), "x\n");
    writeFileSync(path.join(created.path, "docs-only.txt"), "outside scopes\n");
    git(created.path, ["add", "packages/app/evil$(touch scoped-injected).txt", "docs-only.txt"]);
    git(created.path, ["commit", "-qm", "change app package"]);

    const payload = parseCliJson<{
      type: string;
      execution?: unknown;
      pathScopes: {
        fallback: boolean;
        changedFiles: string[];
        unmatchedFiles: string[];
        executions: Array<{ scope?: string; passed: boolean; matchedFiles: string[] }>;
      };
    }>(runCli(["worktree", "verify", "42", "--json"], repo));

    expect(payload.type).toBe("sfactory.worktree-verification");
    expect(payload.execution).toBeUndefined();
    expect(payload.pathScopes.fallback).toBe(false);
    expect(payload.pathScopes.changedFiles).toEqual([
      "docs-only.txt",
      "packages/app/evil$(touch scoped-injected).txt",
    ]);
    expect(payload.pathScopes.unmatchedFiles).toEqual(["docs-only.txt"]);
    expect(payload.pathScopes.executions).toHaveLength(1);
    expect(payload.pathScopes.executions[0]).toMatchObject({
      scope: "packages/app",
      passed: true,
      matchedFiles: ["packages/app/evil$(touch scoped-injected).txt"],
    });
    expect(existsSync(markers.appMarker)).toBe(true);
    expect(existsSync(markers.apiMarker)).toBe(false);
    expect(existsSync(markers.rootMarker)).toBe(false);
    expect(existsSync(path.join(created.path, "scoped-injected"))).toBe(false);
  });

  test("worktree verify uses the root command when no path scope matches", () => {
    const repo = createGitRepo();
    const markers = scopedVerificationFixture(repo);
    const created = parseCliJson<{ path: string }>(
      runCli(["worktree", "create", "42", "scoped-verify", "feat", "--json"], repo),
    );
    writeFileSync(path.join(created.path, "docs-only.txt"), "x\n");

    const payload = parseCliJson<{
      pathScopes: {
        fallback: boolean;
        executions: Array<{ scope?: string; passed: boolean; command: string }>;
      };
    }>(runCli(["worktree", "verify", "42", "--json"], repo));

    expect(payload.pathScopes.fallback).toBe(true);
    expect(payload.pathScopes.executions).toHaveLength(1);
    expect(payload.pathScopes.executions[0]?.scope).toBeUndefined();
    expect(payload.pathScopes.executions[0]?.passed).toBe(true);
    expect(existsSync(markers.rootMarker)).toBe(true);
    expect(existsSync(markers.appMarker)).toBe(false);
    expect(existsSync(markers.apiMarker)).toBe(false);
  });

  test("worktree verify emits stable host execution evidence", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, "verify.cjs"), 'console.log("verified");\n');
    git(repo, ["add", "verify.cjs"]);
    git(repo, ["commit", "-qm", "add verifier"]);
    writeFactoryConfig(repo, { verifyCommand: "node verify.cjs" });
    const created = runCli(["worktree", "create", "42", "verify", "feat", "--json"], repo);
    expectCliSuccess(created);
    const payload = parseCliJson<{
      type: string;
      execution: { mode: string; passed: boolean; stdoutTail: string };
    }>(runCli(["worktree", "verify", "42", "--json"], repo));
    expect(payload.type).toBe("sfactory.worktree-verification");
    expect(payload.execution.mode).toBe("host");
    expect(payload.execution.passed).toBe(true);
    expect(payload.execution.stdoutTail).toContain("verified");
  });

  test("worktree verify emits failing stderr evidence exactly once in JSON mode", () => {
    const repo = createGitRepo();
    const evidenceMarker = "stderr-evidence-end";
    const sentinel = `${"x".repeat(5000)}-${evidenceMarker}`;
    writeFileSync(
      path.join(repo, "verify-fail.cjs"),
      `console.error(${JSON.stringify(sentinel)});\nprocess.exit(17);\n`,
    );
    git(repo, ["add", "verify-fail.cjs"]);
    git(repo, ["commit", "-qm", "add failing verifier"]);
    writeFactoryConfig(repo, { verifyCommand: "node verify-fail.cjs" });
    const created = runCli(["worktree", "create", "42", "verify-failure", "feat", "--json"], repo);
    expectCliSuccess(created);

    const result = runCli(["worktree", "verify", "42", "--json"], repo);

    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      schemaVersion: number;
      type: string;
      execution: { passed: boolean; status: number; stderrTail: string };
    };
    expect(payload.schemaVersion).toBe(1);
    expect(payload.type).toBe("sfactory.worktree-verification");
    expect(payload.execution.passed).toBe(false);
    expect(payload.execution.status).toBe(17);
    expect(payload.execution.stderrTail).toContain(sentinel);
    const errorPayload = JSON.parse(result.stderr) as {
      schemaVersion: number;
      type: string;
      code: string;
      message: string;
    };
    expect(errorPayload.schemaVersion).toBe(1);
    expect(errorPayload.type).toBe("sfactory.error");
    expect(errorPayload.code).toBe("VERIFICATION_FAILED");
    expect(errorPayload.message).not.toContain(evidenceMarker);
    expect((result.stdout + result.stderr).split(evidenceMarker).length - 1).toBe(1);
  });

  test("worktree verify human output retains stdout-only failure evidence exactly once", () => {
    const repo = createGitRepo();
    const sentinel = "stdout-only-evidence-for-diagnosis";
    writeFileSync(
      path.join(repo, "verify-fail.cjs"),
      `console.log(${JSON.stringify(sentinel)});\nprocess.exit(17);\n`,
    );
    git(repo, ["add", "verify-fail.cjs"]);
    git(repo, ["commit", "-qm", "add failing verifier"]);
    writeFactoryConfig(repo, { verifyCommand: "node verify-fail.cjs" });
    const created = runCli(["worktree", "create", "42", "verify-failure", "feat", "--json"], repo);
    expectCliSuccess(created);

    const result = runCli(["worktree", "verify", "42"], repo);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("stdout tail:");
    expect(result.stdout).toContain(sentinel);
    expect(result.stderr).toContain("[VERIFICATION_FAILED]");
    expect(result.stderr).not.toContain(sentinel);
    expect((result.stdout + result.stderr).split(sentinel).length - 1).toBe(1);
  });

  test("worktree verify human output retains stdout and stderr failure evidence exactly once", () => {
    const repo = createGitRepo();
    const stdoutSentinel = "stdout-stream-evidence-for-diagnosis";
    const stderrSentinel = "stderr-stream-evidence-for-diagnosis";
    writeFileSync(
      path.join(repo, "verify-fail.cjs"),
      `console.log(${JSON.stringify(stdoutSentinel)});\nconsole.error(${JSON.stringify(stderrSentinel)});\nprocess.exit(17);\n`,
    );
    git(repo, ["add", "verify-fail.cjs"]);
    git(repo, ["commit", "-qm", "add failing verifier"]);
    writeFactoryConfig(repo, { verifyCommand: "node verify-fail.cjs" });
    const created = runCli(["worktree", "create", "42", "verify-failure", "feat", "--json"], repo);
    expectCliSuccess(created);

    const result = runCli(["worktree", "verify", "42"], repo);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("stdout tail:");
    expect(result.stdout).toContain(stdoutSentinel);
    expect(result.stdout).toContain("stderr tail:");
    expect(result.stdout).toContain(stderrSentinel);
    expect(result.stderr).toContain("[VERIFICATION_FAILED]");
    expect(result.stderr).not.toContain(stdoutSentinel);
    expect(result.stderr).not.toContain(stderrSentinel);
    expect((result.stdout + result.stderr).split(stdoutSentinel).length - 1).toBe(1);
    expect((result.stdout + result.stderr).split(stderrSentinel).length - 1).toBe(1);
  });

  test("worktree verify human success output remains unchanged for stdout-only commands", () => {
    const repo = createGitRepo();
    const sentinel = "successful-stdout-evidence-not-in-human-report";
    writeFileSync(path.join(repo, "verify.cjs"), `console.log(${JSON.stringify(sentinel)});\n`);
    git(repo, ["add", "verify.cjs"]);
    git(repo, ["commit", "-qm", "add verifier"]);
    writeFactoryConfig(repo, { verifyCommand: "node verify.cjs" });
    const created = runCli(["worktree", "create", "42", "verify-success", "feat", "--json"], repo);
    expectCliSuccess(created);

    const result = runCli(["worktree", "verify", "42"], repo);

    expectCliSuccess(result);
    expect(result.stdout).toContain("Verification passed: node verify.cjs");
    expect(result.stdout).not.toContain("stdout tail:");
    expect(result.stdout).not.toContain(sentinel);
  });
});

describe("PR approval artifact maintenance CLI", () => {
  test("pr approvals list uses the package-aware revoke command", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    writePrApprovalArtifact(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: "0123456789abcdef0123456789abcdef01234567",
      baseRefOid: "89abcdef0123456789abcdef0123456789abcdef",
      exceptionKinds: ["untrusted"],
    });

    const result = runCli(["pr", "approvals", "list"], repo);
    expectCliSuccess(result);
    expect(result.stdout).toContain("npm run factory -- pr approvals revoke <pr>");
    expect(result.stdout).not.toContain("${inferCliPrefix");
  });

  test("pr approvals list sanitizes record-file-derived strings in human output only", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writePrApprovalArtifact(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: "0123456789abcdef0123456789abcdef01234567",
      baseRefOid: "89abcdef0123456789abcdef0123456789abcdef",
      exceptionKinds: ["untrusted"],
      approvedBy: "operator\u001B[7malicious\u001B[27m",
    });

    const human = runCli(["pr", "approvals", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("operator");
    expect(human.stdout).not.toContain("\u001B");

    const payload = parseCliJson<{ approvals: { approvedBy?: string }[] }>(
      runCli(["pr", "approvals", "list", "--json"], repo),
    );
    expect(payload.approvals[0]?.approvedBy).toBe("operator\u001B[7malicious\u001B[27m");
  });

  test("pr approvals prune previews and removes only expired artifacts", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const headOid = "0123456789abcdef0123456789abcdef01234567";
    const baseOid = "89abcdef0123456789abcdef0123456789abcdef";
    const expired = writePrApprovalArtifact(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: headOid,
      baseRefOid: baseOid,
      exceptionKinds: ["untrusted"],
      approvedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const current = writePrApprovalArtifact(repo, {
      repository: "example/repo",
      prNumber: 56,
      headRefOid: headOid,
      baseRefOid: baseOid,
      exceptionKinds: ["untrusted"],
      approvedAt: new Date().toISOString(),
    });

    const preview = parseCliJson<{
      type: string;
      dryRun: boolean;
      kept: number;
      removed: { file: string; reason: string; prNumber?: number }[];
    }>(runCli(["pr", "approvals", "prune", "--dry-run", "--json"], repo));
    expect(preview.type).toBe("sfactory.pr-approvals-prune");
    expect(preview.dryRun).toBe(true);
    expect(preview.removed).toEqual([
      expect.objectContaining({
        file: path.basename(expired.path),
        reason: "expired",
        prNumber: 55,
      }),
    ]);
    expect(preview.kept).toBe(1);
    expect(existsSync(expired.path)).toBe(true);

    const pruned = parseCliJson<{ kept: number; removed: { file: string }[] }>(
      runCli(["pr", "approvals", "prune", "--json"], repo),
    );
    expect(pruned.removed.map((entry) => entry.file)).toEqual([path.basename(expired.path)]);
    expect(pruned.kept).toBe(1);
    expect(existsSync(expired.path)).toBe(false);
    expect(existsSync(current.path)).toBe(true);
  });
});

describe("PR escalation record observability CLI", () => {
  const headOid = "0123456789abcdef0123456789abcdef01234567";
  const baseOid = "89abcdef0123456789abcdef0123456789abcdef";

  test("pr escalations list reports records and expiry status in JSON and human output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const fresh = writePrEscalationRecord(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: headOid,
      baseRefOid: baseOid,
      exceptionKinds: ["untrusted", "control-plane"],
      requestedBy: "human-operator",
    });
    const expired = writePrEscalationRecord(repo, {
      repository: "example/repo",
      prNumber: 56,
      headRefOid: headOid,
      baseRefOid: baseOid,
      exceptionKinds: ["untrusted"],
      requestedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });

    const payload = parseCliJson<{
      type: string;
      escalations: {
        file: string;
        prNumber?: number;
        exceptionKinds?: string[];
        headRefOid?: string;
        baseRefOid?: string;
        requestedAt?: string;
        requestedBy?: string;
        expired?: boolean;
      }[];
    }>(runCli(["pr", "escalations", "list", "--json"], repo));
    expect(payload.type).toBe("sfactory.pr-escalation-list");
    expect(payload.escalations.map((entry) => entry.file)).toEqual(
      [path.basename(fresh.path), path.basename(expired.path)].sort(),
    );
    const freshEntry = payload.escalations.find((entry) => entry.prNumber === 55);
    expect(freshEntry).toEqual(
      expect.objectContaining({
        headRefOid: headOid,
        baseRefOid: baseOid,
        exceptionKinds: ["control-plane", "untrusted"],
        requestedBy: "human-operator",
        expired: false,
      }),
    );
    const expiredEntry = payload.escalations.find((entry) => entry.prNumber === 56);
    expect(expiredEntry?.expired).toBe(true);

    const human = runCli(["pr", "escalations", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("PR #55");
    expect(human.stdout).toContain("control-plane+untrusted");
    expect(human.stdout).toContain("PR #56");
    expect(human.stdout).toContain("(expired)");
    expect(human.stdout).toContain("pr request-approval <pr>");
  });

  test("pr escalations list reports malformed entries and an empty store without failing", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const empty = runCli(["pr", "escalations", "list"], repo);
    expectCliSuccess(empty);
    expect(empty.stdout).toContain("No local PR escalation records exist.");

    mkdirSync(path.join(repo, ".factory", "escalations"), { recursive: true });
    writeFileSync(path.join(repo, ".factory", "escalations", "bad.json"), "{not json", {
      mode: 0o600,
    });
    const malformed = parseCliJson<{
      escalations: { file: string; malformed?: string }[];
    }>(runCli(["pr", "escalations", "list", "--json"], repo));
    expect(malformed.escalations).toEqual([
      expect.objectContaining({ file: "bad.json", malformed: expect.any(String) }),
    ]);
  });

  test("pr escalations list sanitizes record-file-derived strings in human output only", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writePrEscalationRecord(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: headOid,
      baseRefOid: baseOid,
      exceptionKinds: ["untrusted"],
      requestedBy: "operator\u001B[7malicious\u001B[27m",
    });
    mkdirSync(path.join(repo, ".factory", "escalations"), { recursive: true });
    // Windows rejects control characters in file names, so cover the
    // control-character filename case only where the filesystem allows it.
    const malformedFile = process.platform === "win32" ? "bad.json" : "bad\u001B[31m.json";
    writeFileSync(path.join(repo, ".factory", "escalations", malformedFile), "{not json", {
      mode: 0o600,
    });

    const human = runCli(["pr", "escalations", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("operator");
    expect(human.stdout).not.toContain("\u001B");

    const payload = parseCliJson<{ escalations: { requestedBy?: string }[] }>(
      runCli(["pr", "escalations", "list", "--json"], repo),
    );
    expect(payload.escalations.find((entry) => entry.requestedBy)?.requestedBy).toBe(
      "operator\u001B[7malicious\u001B[27m",
    );
  });
});

describe("deterministic gate audit recording", () => {
  function auditEntries(repo: string): Record<string, unknown>[] {
    const file = path.join(repo, ".factory", "audit", "audit.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  test("issue transition records pass and failure entries as a valid chain", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ issueLabels: ["factory:needs-human"], issueEvents: [] }),
    });
    try {
      const passed = runCli(["issue", "transition", "42", "--to", "factory:draft", "--json"], repo);
      expectCliSuccess(passed);
      const entries = auditEntries(repo);
      expect(entries).toHaveLength(1);
      const entry = entries[0]!;
      expect(entry.type).toBe("sfactory.audit-entry");
      expect(entry.step).toBe("issue.transition");
      expect(entry.stepType).toBe("agent");
      expect(entry.outcome).toBe("pass");
      expect(entry.exitCode).toBe(0);
      expect(entry.issueNumber).toBe(42);
      expect(entry.seq).toBe(1);
      expect(entry.prevHash).toBe("0".repeat(64));
      expect(entry.entryHash).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.inputHash).toMatch(/^[0-9a-f]{64}$/);
      expect(verifyAuditChain(repo).entries).toBe(1);
    } finally {
      restore();
    }

    const failed = runCli(["issue", "transition", "42", "--to", "factory:ready", "--json"], repo);
    expectCliFailure(failed);
    const entries = auditEntries(repo);
    expect(entries).toHaveLength(2);
    expect(entries[1]!.outcome).toBe("punch_to_human");
    expect(entries[1]!.detailCode).toBe("ISSUE_LIFECYCLE_REFUSED");
    expect(entries[1]!.exitCode).toBe(1);
    expect(entries[1]!.prevHash).toBe(entries[0]!.entryHash);
    expect(entries[1]!.seq).toBe(2);
    expect(verifyAuditChain(repo).entries).toBe(2);
    // The audit log contains digests/metadata only — never raw gate payloads.
    expect(readFileSync(path.join(repo, ".factory", "audit", "audit.jsonl"), "utf8")).not.toContain(
      "factory:needs-human",
    );
  });

  test("a corrupt audit store warns on stderr without changing exit status or JSON stdout", () => {
    const repo = createGitRepo();
    secureConfig(repo);
    mkdirSync(path.join(repo, ".factory", "audit"), { recursive: true });
    writeFileSync(path.join(repo, ".factory", "audit", "audit.jsonl"), "not json\n");
    const restore = installFakeGh(repo, {
      api: fakeGithubApi({ issueLabels: ["factory:needs-human"], issueEvents: [] }),
    });
    try {
      const passed = runCli(["issue", "transition", "42", "--to", "factory:draft", "--json"], repo);
      expect(passed.status).toBe(0);
      expect(passed.stderr).toContain("warning: audit evidence for issue.transition");
      expect(passed.stderr).toContain("AUDIT_CORRUPT");
      expect(() => JSON.parse(passed.stdout)).not.toThrow();
    } finally {
      restore();
    }
    expect(() => verifyAuditChain(repo)).toThrow(/corrupt/);
  });

  test("worktree verify records pass and failure outcomes without copying command output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, { verifyCommand: "exit 3" });
    const created = parseCliJson<{ path: string }>(
      runCli(["worktree", "create", "42", "audit-verify", "feat", "--json"], repo),
    );
    expect(existsSync(created.path)).toBe(true);
    const result = runCli(["worktree", "verify", "42", "--json"], repo);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const entries = auditEntries(repo);
    const verify = entries.find((entry) => entry.step === "worktree.verify");
    expect(verify).toBeDefined();
    expect(verify!.outcome).toBe("fail_workflow");
    expect(verify!.detailCode).toBe("VERIFICATION_FAILED");
    expect(verify!.issueNumber).toBe(42);
    expect(verifyAuditChain(repo).entries).toBe(entries.length);
  });
});
