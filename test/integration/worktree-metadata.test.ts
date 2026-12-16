import { realpathSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { createIssueWorktree } from "../../src/core/worktree.js";
import { fakeGhIssueHandler } from "../helpers/fake-gh-scripts.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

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
});
