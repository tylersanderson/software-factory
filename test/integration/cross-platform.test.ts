import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cleanIssueWorktree, createIssueWorktree } from "../../src/core/worktree.js";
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

  test("issue worktrees work when paths contain emoji and non-BMP Unicode", () => {
    const repo = createGitRepo("repo emoji 😀🧠");
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "48", "emoji path", "feat");
    expect(result.status).toBe("created");
    expect(result.path).toContain("repo emoji 😀🧠-wt-48");
    expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
  });

  test.runIf(process.platform === "darwin")(
    "accepts NFC/NFD repository path aliases where the filesystem provides them",
    () => {
      const repo = createGitRepo("repo-café");
      writeFactoryConfig(repo);
      const alias = path.join(path.dirname(repo), "repo-cafe\u0301");
      if (!existsSync(alias)) return;
      const result = createIssueWorktree(alias, "49", "unicode alias", "feat");
      expect(result.status).toBe("created");
      expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
    },
  );

  test.runIf(process.platform === "darwin" || process.platform === "win32")(
    "accepts case-variant repository invocation paths on case-insensitive filesystems",
    () => {
      const repo = createGitRepo("case-repo");
      writeFactoryConfig(repo);
      const alias = path.join(path.dirname(repo), "CASE-REPO");
      if (!existsSync(alias)) return;
      const result = createIssueWorktree(alias, "50", "case alias", "feat");
      expect(result.status).toBe("created");
      expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
    },
  );

  test.runIf(process.platform !== "win32")(
    "creates reuses and cleans worktrees through a symlinked checkout path",
    () => {
      const repo = createGitRepo("symlink-target-repo");
      writeFactoryConfig(repo);
      const alias = path.join(path.dirname(repo), "symlinked-checkout");
      symlinkSync(repo, alias, "dir");

      const created = createIssueWorktree(alias, "51", "symlink checkout", "feat");
      expect(created.status).toBe("created");
      const reused = createIssueWorktree(alias, "51", "symlink checkout", "feat");
      expect(reused.status).toBe("reused");
      const removed = cleanIssueWorktree(alias, "51");
      expect(removed.status).toBe("removed");
      expect(existsSync(created.path)).toBe(false);
    },
  );

  test.runIf(process.platform === "win32")(
    "creates reuses and cleans worktrees through a directory junction checkout path",
    () => {
      const repo = createGitRepo("junction-target-repo");
      writeFactoryConfig(repo);
      const alias = path.join(path.dirname(repo), "junction-checkout");
      symlinkSync(repo, alias, "junction");

      const created = createIssueWorktree(alias, "52", "junction checkout", "feat");
      expect(created.status).toBe("created");
      const reused = createIssueWorktree(alias, "52", "junction checkout", "feat");
      expect(reused.status).toBe("reused");
      const removed = cleanIssueWorktree(alias, "52");
      expect(removed.status).toBe("removed");
      expect(existsSync(created.path)).toBe(false);
    },
  );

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
