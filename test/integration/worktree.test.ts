import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  cleanIssueWorktree,
  createIssueWorktree,
  createPrWorktree,
} from "../../src/core/worktree.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("issue worktrees", () => {
  test("creates and idempotently reuses an isolated sibling worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "42", "mobile drawer", "feat");
    expect(result.status).toBe("created");
    expect(result.branch).toBe("feat/issue-42-mobile-drawer");
    expect(result.nextSkillCommand).toBe("/factory-run 42");
    expect(result.cleanupCommand).toBe("software-factory worktree clean 42");
    expect(realpathSync.native(result.path)).toBe(
      realpathSync.native(path.join(path.dirname(repo), "repo-wt-42")),
    );
    expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
    expect(git(result.path, ["branch", "--show-current"]).trim()).toBe(result.branch);

    const reused = createIssueWorktree(repo, "42", "mobile drawer", "feat");
    expect(reused.status).toBe("reused");
    expect(reused.path).toBe(result.path);
  });

  test("copies configured template files and runs matching setup commands", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    git(repo, ["add", "package-lock.json"]);
    git(repo, ["commit", "-qm", "add lockfile"]);
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [
          {
            command: "node --version",
            ifFileExists: "package-lock.json",
            ifMissing: "node_modules",
          },
        ],
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const result = createIssueWorktree(repo, "7", "env setup", "fix");
    expect(readFileSync(path.join(result.path, ".env.local"), "utf8")).toBe("EXAMPLE=1\n");
    expect(result.setup?.status).toBe("ran");
    expect(result.setup?.commands).toEqual(["node --version"]);
  });

  test.skipIf(process.platform === "win32")(
    "rejects a dangling symlinked copy destination on worktree reuse",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: false }],
          setupCommands: [],
          prSetup: "never",
          trustedPrAuthors: [],
        },
      });
      const created = createIssueWorktree(repo, "13", "copy guard", "fix");
      const destination = path.join(created.path, ".env.local");
      rmSync(destination, { force: true });
      symlinkSync(path.join(created.path, "missing-target"), destination);
      expect(() => createIssueWorktree(repo, "13", "copy guard", "fix")).toThrow(/symlink/);
    },
  );

  test("rejects an existing non-worktree directory and branch collisions", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const collisionPath = path.join(path.dirname(repo), "repo-wt-8");
    mkdirSync(collisionPath);
    expect(() => createIssueWorktree(repo, "8", "x", "feat")).toThrow(/not a linked worktree/);

    const first = createIssueWorktree(repo, "9", "same", "feat");
    writeFileSync(path.join(first.path, "other"), "x");
    expect(() => createIssueWorktree(repo, "10", "same", "feat")).not.toThrow();
    const branch = "feat/issue-11-same";
    git(repo, ["branch", branch]);
    const wt2 = path.join(path.dirname(repo), "elsewhere");
    git(repo, ["worktree", "add", "-q", wt2, branch]);
    expect(() => createIssueWorktree(repo, "11", "same", "feat")).toThrow(/already checked out/);
  });

  test("cleans an issue worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "12", "cleanup", "chore");
    const removed = cleanIssueWorktree(repo, "12");
    expect(removed.status).toBe("removed");
    expect("port" in removed).toBe(false);
    expect("nextSkillCommand" in removed).toBe(false);
    expect("cleanupCommand" in removed).toBe(false);
    expect(existsSync(result.path)).toBe(false);
  });
});

describe("PR worktrees", () => {
  test.skipIf(process.platform === "win32")(
    "creates a PR worktree through gh and skips setup by default",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const restore = installFakeGh(
        repo,
        `if [[ "$1 $2" == "pr view" ]]; then echo '{"headRefName":"dependabot/npm/x","author":{"login":"app/dependabot"}}'; exit 0; fi
if [[ "$1 $2" == "pr checkout" ]]; then git checkout -q -b dependabot/npm/x; exit 0; fi
exit 1`,
      );
      try {
        const result = createPrWorktree(repo, "55");
        expect(result.status).toBe("created");
        expect(realpathSync.native(result.path)).toBe(
          realpathSync.native(path.join(path.dirname(repo), "repo-wt-pr-55")),
        );
        expect(result.branch).toBe("dependabot/npm/x");
        expect(result.nextSkillCommand).toBe("/factory-triage 55");
        expect(result.cleanupCommand).toBe("software-factory worktree clean-pr 55");
        expect(result.setup?.status).toBe("skipped");
      } finally {
        restore();
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "does not execute setup commands or copy files for an untrusted PR",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
          setupCommands: [{ command: "touch setup-ran" }],
          prSetup: "never",
          trustedPrAuthors: [],
        },
      });
      const restore = installFakeGh(
        repo,
        `if [[ "$1 $2" == "pr view" ]]; then echo '{"headRefName":"outside/change","author":{"login":"external-user"}}'; exit 0; fi
if [[ "$1 $2" == "pr checkout" ]]; then git checkout -q -b outside/change; exit 0; fi
exit 1`,
      );
      try {
        const result = createPrWorktree(repo, "57");
        expect(result.setup?.status).toBe("skipped");
        expect(result.setup?.reason).toBe("prSetup is never");
        expect(existsSync(path.join(result.path, "setup-ran"))).toBe(false);
        expect(existsSync(path.join(result.path, ".env.local"))).toBe(false);
      } finally {
        restore();
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "removes the worktree when trusted setup fails so a retry cannot reuse a partial state",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [{ command: 'node -e "process.exit(1)"' }],
          prSetup: "trusted-authors",
          trustedPrAuthors: ["app/dependabot"],
        },
      });
      const restore = installFakeGh(
        repo,
        `if [[ "$1 $2" == "pr view" ]]; then echo '{"headRefName":"dependabot/npm/x","author":{"login":"app/dependabot"}}'; exit 0; fi
if [[ "$1 $2" == "pr checkout" ]]; then git checkout -q -b dependabot/npm/x; exit 0; fi
exit 1`,
      );
      try {
        const worktreeDir = path.join(path.dirname(repo), "repo-wt-pr-56");
        expect(() => createPrWorktree(repo, "56")).toThrow(/setup command failed/);
        expect(existsSync(worktreeDir)).toBe(false);
        expect(git(repo, ["worktree", "list", "--porcelain"])).not.toContain("repo-wt-pr-56");
      } finally {
        restore();
      }
    },
  );
});
