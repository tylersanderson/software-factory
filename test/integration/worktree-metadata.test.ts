import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadConfig } from "../../src/core/config.js";
import {
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";
import { transitionIssueLifecycle } from "../../src/core/lifecycle.js";
import { createIssueWorktree } from "../../src/core/worktree.js";
import { fakeGhIssueHandler } from "../helpers/fake-gh-scripts.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";
import { fakeGithubIssueApi } from "../helpers/fake-github-issue-api.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

interface FakeIssueState {
  title: string;
  body?: string;
  labels: string[];
  comments: Array<{
    id: number;
    body: string;
    created_at: string;
    user?: { login: string };
  }>;
}

function simulateHumanReadyRenewal(state: FakeIssueState): void {
  const id = Math.max(0, ...state.comments.map((comment) => comment.id)) + 1;
  const createdAt = new Date(Date.parse("2026-01-03T00:00:00Z") + id * 1000).toISOString();
  const record = makeIssueReadyBindingRecord({
    issueNumber: 42,
    title: state.title,
    body: state.body ?? "",
    readyEventCreatedAt: "2026-01-01T00:00:00Z",
    actorLogin: "human-operator",
    recordedAt: createdAt,
  });
  state.comments.push({
    id,
    body: renderIssueReadyBindingComment(record),
    created_at: createdAt,
    user: { login: "human-operator" },
  });
}

describe("issue metadata driven branch naming", () => {
  test("positive title and label metadata determine slug and prefix with exact gh invocation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    const restore = installFakeGh(repo, {
      issue: fakeGhIssueHandler(42, "Crash on save!", ["bug"]),
    });
    try {
      const result = createIssueWorktree(repo, "42");
      expect(result.branch).toBe("fix/issue-42-crash-on-save");
      expect(result.warnings.some((warning) => warning.includes("unable to load issue"))).toBe(
        false,
      );

      const issueCalls = restore.invocations().filter((entry) => entry.endpoint === "issue");
      expect(issueCalls).toHaveLength(1);
      expect(issueCalls[0]?.argv.slice(0, 4)).toEqual(["view", "42", "--json", "title,labels"]);
      expect(issueCalls[0]?.argv).toContain("--repo");
      expect(issueCalls[0]?.argv).toContain("acme/widgets");
      expect(realpathSync.native(issueCalls[0]!.cwd)).toBe(realpathSync.native(repo));
    } finally {
      restore();
    }
  });

  test("enhancement metadata chooses feat and slugs non-ASCII titles deterministically", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, {
      issue: fakeGhIssueHandler(43, "Add import/export v2", ["enhancement"]),
    });
    try {
      const result = createIssueWorktree(repo, "43");
      expect(result.branch).toBe("feat/issue-43-add-import-export-v2");
    } finally {
      restore();
    }
  });

  test("reuses the recorded branch when issue title and type metadata change", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const metadataPath = path.join(repo, ".fake-github-issue-metadata.json");
    writeFileSync(
      metadataPath,
      `${JSON.stringify({ title: "Crash on save!", labels: ["bug"] })}\n`,
    );
    const restore = installFakeGh(repo, {
      issue: fakeGhIssueHandler(42, "Crash on save!", ["bug"]),
    });
    try {
      const created = createIssueWorktree(repo, "42");
      expect(created.status).toBe("created");
      expect(created.branch).toBe("fix/issue-42-crash-on-save");
      const originalHead = git(created.path, ["rev-parse", "HEAD"]).trim();
      writeFileSync(path.join(created.path, "README.md"), "# fixture\nlocal edit\n");
      writeFileSync(path.join(created.path, "untracked-work.txt"), "preserve me\n");

      writeFileSync(
        metadataPath,
        `${JSON.stringify({ title: "Renamed durable worktree", labels: ["enhancement"] })}\n`,
      );
      const reused = createIssueWorktree(repo, "42");
      expect(reused.status).toBe("reused");
      expect(reused.path).toBe(created.path);
      expect(reused.branch).toBe(created.branch);
      expect(git(created.path, ["branch", "--show-current"]).trim()).toBe(created.branch);
      expect(git(created.path, ["rev-parse", "HEAD"]).trim()).toBe(originalHead);
      expect(readFileSync(path.join(created.path, "README.md"), "utf8")).toBe(
        "# fixture\nlocal edit\n",
      );
      expect(readFileSync(path.join(created.path, "untracked-work.txt"), "utf8")).toBe(
        "preserve me\n",
      );
      expect(reused.warnings.join("\n")).not.toMatch(/clean|cleanup/i);
    } finally {
      restore();
    }
  });

  test(
    "strict lifecycle and ownership validation still gate metadata-changed reuse",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, {
        security: {
          lifecycleMode: "strict",
          prExecutionMode: "host",
        },
      });
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({ issueLabels: ["factory:ready"] }),
      });
      try {
        transitionIssueLifecycle(repo, 42, "factory:in-progress", loadConfig(repo), {
          claimMode: "fresh",
        });
        const created = createIssueWorktree(repo, "42");
        expect(created.status).toBe("created");
        const statePath = path.join(repo, ".fake-github-issue-state.json");
        const state = JSON.parse(readFileSync(statePath, "utf8")) as FakeIssueState;
        state.title = "Renamed strict issue";
        state.labels = ["factory:in-progress", "enhancement"];
        writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

        expect(() => createIssueWorktree(repo, "42")).toThrow(/title\/body digest does not match/);
        simulateHumanReadyRenewal(state);
        writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

        const reused = createIssueWorktree(repo, "42");
        expect(reused.status).toBe("reused");
        expect(reused.branch).toBe(created.branch);

        state.labels = ["factory:draft", "enhancement"];
        writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
        expect(() => createIssueWorktree(repo, "42")).toThrow(/not approved for implementation/);
      } finally {
        restore();
      }
    },
  );

  test("metadata changes do not bypass a genuinely mismatched ownership record", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "strict",
        prExecutionMode: "host",
      },
    });
    const restore = installFakeGh(repo, {
      api: fakeGithubIssueApi({ issueLabels: ["factory:ready"] }),
    });
    try {
      transitionIssueLifecycle(repo, 42, "factory:in-progress", loadConfig(repo), {
        claimMode: "fresh",
      });
      const created = createIssueWorktree(repo, "42");
      writeFileSync(path.join(created.path, "untracked-work.txt"), "preserve me\n");
      const statePath = path.join(repo, ".fake-github-issue-state.json");
      const state = JSON.parse(readFileSync(statePath, "utf8")) as FakeIssueState;
      state.title = "Renamed strict issue";
      state.labels = ["factory:in-progress", "enhancement"];
      simulateHumanReadyRenewal(state);
      const ownershipComment = state.comments.find((comment) =>
        comment.body.includes("sfactory:issue-ownership-v1"),
      );
      const ownershipBody = ownershipComment?.body ?? "";
      const payload = ownershipBody.match(/<!-- sfactory:issue-ownership-v1\n([^\n]+)\n-->/)?.[1];
      expect(payload).toBeTruthy();
      const record = JSON.parse(payload!) as {
        owner: { actorLogin: string; sessionId: string };
      };
      record.owner = { actorLogin: "human-operator", sessionId: "other-session" };
      ownershipComment!.body = ownershipBody.replace(payload!, JSON.stringify(record));
      writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

      expect(() => createIssueWorktree(repo, "42")).toThrow(
        /owned by human-operator in session other-session/,
      );
      expect(git(created.path, ["branch", "--show-current"]).trim()).toBe(created.branch);
      expect(readFileSync(path.join(created.path, "untracked-work.txt"), "utf8")).toBe(
        "preserve me\n",
      );
    } finally {
      restore();
    }
  });
});
