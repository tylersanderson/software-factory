import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createIssueWorktree } from "../../src/core/worktree.js";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("cross-platform path and line-ending behavior", () => {
  test("issue worktrees work when repository and worktree paths contain spaces and Unicode", () => {
    const repo = createGitRepo("repo space café");
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "46", "unicode path", "feat");
    expect(result.status).toBe("created");
    expect(result.path).toContain("repo space café-wt-46");
    expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
    expect(git(result.path, ["branch", "--show-current"]).trim()).toBe(
      "feat/issue-46-unicode-path",
    );
  });

  test("copyFiles preserve CRLF bytes exactly when git checkout is not allowed to normalize them", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "FIRST=1\r\nSECOND=2\r\n");
    git(repo, ["add", ".env.example"]);
    git(repo, ["commit", "-qm", "add CRLF template"]);
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local" }],
        setupCommands: [],
      },
    });

    const result = createIssueWorktree(repo, "47", "crlf copy", "fix");
    expect(readFileSync(path.join(result.path, ".env.local"), "utf8")).toBe(
      "FIRST=1\r\nSECOND=2\r\n",
    );
  });

  test.runIf(process.platform === "win32")(
    "rejects junctions in managed output paths on Windows",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const outside = path.join(path.dirname(repo), "junction-target");
      mkdirSync(outside, { recursive: true });
      mkdirSync(path.join(repo, ".agents/skills"), { recursive: true });
      symlinkSync(outside, path.join(repo, ".agents/skills/factory-run"), "junction");
      expect(() => syncProject(repo, { force: true })).toThrow(/symlink/);
    },
  );
});
