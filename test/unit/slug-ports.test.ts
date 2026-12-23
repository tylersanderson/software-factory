import { describe, expect, test } from "vitest";
import { resolveFactoryPort } from "../../src/core/ports.js";
import {
  branchTypeFromLabels,
  issueBranchName,
  issueNumberFromBranch,
  issueWorktreeName,
  prWorktreeName,
  renderWorktreeName,
  slugify,
} from "../../src/core/slug.js";

describe("factory naming", () => {
  test("slugifies titles like the original workflow", () => {
    expect(slugify("Fix Mobile Filter Drawer!")).toBe("fix-mobile-filter-drawer");
    expect(slugify("  --Hello__World--  ")).toBe("hello-world");
    expect(slugify(`x${"a".repeat(100)}-tail`)).toHaveLength(40);
    expect(slugify("!!!")).toBe("");
  });

  test("maps labels to branch prefixes", () => {
    expect(branchTypeFromLabels(["bug"])).toBe("fix");
    expect(branchTypeFromLabels(["enhancement"])).toBe("feat");
    expect(branchTypeFromLabels(["maintenance"])).toBe("chore");
    expect(branchTypeFromLabels([])).toBe("chore");
  });

  test("creates branch and worktree names", () => {
    expect(issueBranchName(42, "Mobile drawer", "feat")).toBe("feat/issue-42-mobile-drawer");
    expect(issueWorktreeName("repo", 42)).toBe("repo-wt-42");
    expect(prWorktreeName("repo", 9)).toBe("repo-wt-pr-9");
  });

  test("parses canonical factory issue numbers from branch names", () => {
    expect(issueNumberFromBranch("feat/issue-42-mobile-drawer")).toBe(42);
    expect(issueNumberFromBranch("chore/issue-7")).toBe(7);
    expect(issueNumberFromBranch("feat/issue-042-mobile-drawer")).toBeUndefined();
    expect(issueNumberFromBranch("feat/issue-0")).toBeUndefined();
    expect(issueNumberFromBranch("feat/issue-042")).toBeUndefined();
    expect(issueNumberFromBranch("dependabot/npm/x")).toBeUndefined();
  });

  test("rejects non-portable rendered worktree names from repository names", () => {
    for (const repoName of ["repo?", "repo<name", "repo|name", "repo\\name"]) {
      expect(() => issueWorktreeName(repoName, 42), repoName).toThrow(
        /non-portable|safe directory name/,
      );
    }
    for (const repoName of ["repo.", "repo ", "CON"]) {
      expect(() => renderWorktreeName("{repo}", repoName, 42), repoName).toThrow(
        /non-portable|safe directory name/,
      );
    }
  });
});

describe("factory ports", () => {
  test("allocates stable non-colliding port bands", () => {
    expect(resolveFactoryPort("primary")).toBe(3100);
    expect(resolveFactoryPort("issue", 1)).toBe(3102);
    expect(resolveFactoryPort("issue", 90)).toBe(3101);
    expect(resolveFactoryPort("pr", 1)).toBe(3202);
    expect(resolveFactoryPort("pr", 90)).toBe(3201);
  });

  test("rejects invalid numbers", () => {
    expect(() => resolveFactoryPort("issue", -1)).toThrow();
    expect(() => resolveFactoryPort("pr", 1.5)).toThrow();
  });
});
