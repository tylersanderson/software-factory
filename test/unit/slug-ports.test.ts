import { describe, expect, test } from "vitest";
import { resolveFactoryPort } from "../../src/core/ports.js";
import {
  branchTypeFromLabels,
  issueBranchName,
  issueWorktreeName,
  prWorktreeName,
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
