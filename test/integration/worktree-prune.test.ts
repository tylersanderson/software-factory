import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { pruneFactoryWorktrees } from "../../src/core/worktree.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function normalizeSeparators(value: string): string {
  return value.replaceAll("\\", "/");
}

function expectWorktreeRegistration(registrations: string, worktreePath: string): void {
  expect(normalizeSeparators(registrations)).toContain(normalizeSeparators(worktreePath));
}

function addThenDeleteWorktree(repo: string, name: string, branch: string): string {
  git(repo, ["branch", branch]);
  const worktree = path.join(path.dirname(repo), name);
  git(repo, ["worktree", "add", "-q", worktree, branch]);
  rmSync(worktree, { recursive: true, force: true });
  return worktree;
}

describe("factory worktree prune ownership boundaries", () => {
  test("does not prune a missing registered worktree outside the factory naming contract", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const missing = addThenDeleteWorktree(repo, "user-review-checkout", "user/review");

    const result = pruneFactoryWorktrees(repo);
    expect(result.status).toBe("unchanged");
    expect(result.paths).toEqual([]);
    expectWorktreeRegistration(git(repo, ["worktree", "list", "--porcelain"]), missing);
    expect(git(repo, ["branch", "--list", "user/review"])).toContain("user/review");
  });

  test("does not prune similar names that merely prefix-match factory issue or PR patterns", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const issueLike = addThenDeleteWorktree(repo, "repo-wt-10x", "user/issue-like");
    const prLike = addThenDeleteWorktree(repo, "repo-wt-pr-11x", "user/pr-like");

    const result = pruneFactoryWorktrees(repo);
    expect(result.status).toBe("unchanged");
    const registrations = git(repo, ["worktree", "list", "--porcelain"]);
    expectWorktreeRegistration(registrations, issueLike);
    expectWorktreeRegistration(registrations, prLike);
  });

  test("custom layouts own only their configured template shape", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      layout: {
        worktreeParent: "..",
        issueName: "issue-{number}-{repo}",
        prName: "pr-{number}-{repo}",
      },
    });
    const defaultShape = addThenDeleteWorktree(repo, "repo-wt-42", "user/default-shape");

    const result = pruneFactoryWorktrees(repo);
    expect(result.status).toBe("unchanged");
    expectWorktreeRegistration(git(repo, ["worktree", "list", "--porcelain"]), defaultShape);
  });

  test("does not remove preparation state pointing at a non-factory path", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const stateDir = path.join(repo, ".factory", "worktree-state");
    mkdirSync(stateDir, { recursive: true });
    const userPath = path.join(path.dirname(repo), "user-review-checkout");
    const stateFile = path.join(stateDir, "user-state.json");
    writeFileSync(stateFile, `${JSON.stringify({ path: userPath }, null, 2)}\n`);

    const result = pruneFactoryWorktrees(repo);
    expect(result.status).toBe("unchanged");
    expect(existsSync(stateFile)).toBe(true);
    expect(JSON.parse(readFileSync(stateFile, "utf8"))).toEqual({ path: userPath });
  });
  test("regex-significant repository names still own their exact factory state paths", () => {
    const repo = createGitRepo("repo$&x");
    writeFactoryConfig(repo);
    const stateDir = path.join(repo, ".factory", "worktree-state");
    mkdirSync(stateDir, { recursive: true });
    const factoryPath = path.join(path.dirname(repo), "repo$&x-wt-pr-7");
    const stateFile = path.join(stateDir, "orphan.json");
    writeFileSync(stateFile, `${JSON.stringify({ path: factoryPath }, null, 2)}\n`);

    const result = pruneFactoryWorktrees(repo);
    expect(result.status).toBe("pruned");
    expect(result.actions.join("\n")).toContain("removed orphaned preparation state");
    expect(existsSync(stateFile)).toBe(false);
  });
});
