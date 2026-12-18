import { describe, expect, test } from "vitest";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { createGitRepo, cleanupTempDirs } from "../helpers/git-fixture.js";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 4, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

import { isFactoryPrWorktreePath } from "../../src/core/worktree-paths.js";
import { afterEach } from "vitest";

afterEach(() => cleanupTempDirs());

describe("factory PR worktree path recognition", () => {
  test("recognizes the configured PR worktree and nested paths but not unrelated siblings", () => {
    const repo = createGitRepo();
    const config = validateConfig({});
    const prPath = path.join(path.dirname(repo), "repo-wt-pr-42");
    mkdirSync(path.join(prPath, "nested"), { recursive: true });
    expect(isFactoryPrWorktreePath(prPath, repo, config)).toBe(true);
    expect(isFactoryPrWorktreePath(path.join(prPath, "nested"), repo, config)).toBe(true);
    expect(isFactoryPrWorktreePath(path.join(path.dirname(repo), "repo-wt-42"), repo, config)).toBe(
      false,
    );
    expect(isFactoryPrWorktreePath(path.join(path.dirname(repo), "other"), repo, config)).toBe(
      false,
    );
  });

  test("escapes repository names and template text rather than treating them as regex", () => {
    const repo = createGitRepo("repo$special");
    const config = validateConfig({});
    const exact = path.join(path.dirname(repo), "repo$special-wt-pr-7");
    const regexFalsePositive = path.join(path.dirname(repo), "repospecial-wt-pr-7");
    mkdirSync(exact, { recursive: true });
    mkdirSync(regexFalsePositive, { recursive: true });
    expect(isFactoryPrWorktreePath(exact, repo, config)).toBe(true);
    expect(isFactoryPrWorktreePath(regexFalsePositive, repo, config)).toBe(false);
  });
});
