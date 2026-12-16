import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createIssueWorktree } from "../../src/core/worktree.js";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function packageWithFactoryAliases(packageManager?: string): string {
  return `${JSON.stringify(
    {
      name: "consumer",
      ...(packageManager ? { packageManager } : {}),
      scripts: {
        "factory:worktree": "software-factory worktree create",
        "factory:worktree:clean": "software-factory worktree clean",
        "factory:worktree:pr": "software-factory worktree create-pr",
        "factory:worktree:pr:clean": "software-factory worktree clean-pr",
      },
      devDependencies: { "@tylersanderson/software-factory": "0.1.0" },
    },
    null,
    2,
  )}\n`;
}

describe("setup command shell and output-safety behavior", () => {
  test("explicit shellCommand executes through a shell when intentionally configured", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [{ shellCommand: "echo ran > shell-proof.txt" }],
      },
    });

    const result = createIssueWorktree(repo, "71", "shell setup", "fix");
    expect(result.setup?.status).toBe("ran");
    expect(result.setup?.commands).toEqual(["echo ran > shell-proof.txt"]);
    expect(readFileSync(path.join(result.path, "shell-proof.txt"), "utf8")).toContain("ran");
  });

  test("setup failure messages redact token-shaped output end to end", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: ["-e", "console.error('token=abc12345678'); process.exit(1)"],
          },
        ],
      },
    });

    try {
      createIssueWorktree(repo, "72", "redacted setup", "fix");
      expect.unreachable("setup should fail");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("setup command failed");
      expect(message).not.toContain("abc12345678");
      expect(message).toContain("[redacted]");
    }
  });
});

describe("package-manager-specific rendered CLI commands", () => {
  test("renders yarn aliases without npm run syntax", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), packageWithFactoryAliases("yarn@4.5.0"));
    writeFileSync(path.join(repo, "yarn.lock"), "__metadata:\n  version: 8\n");
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`yarn factory:worktree <issue-number>`");
    expect(context).not.toContain("npm run factory:worktree");
  });

  test("renders bun aliases without npm run syntax", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), packageWithFactoryAliases("bun@1.2.0"));
    writeFileSync(path.join(repo, "bun.lock"), "{}\n");
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`bun run factory:worktree <issue-number>`");
    expect(context).not.toContain("npm run factory:worktree");
  });
});
