import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { expectCliSuccess, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, git } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const initFlags = [
  "init",
  "--yes",
  "--no-install-git-hooks",
  "--no-templates",
  "--skip-package-scripts",
  "--setup-commands",
];

interface InitConfigShape {
  baseBranch?: string;
  verifyCommand?: string;
  worktree?: {
    setupCommands?: {
      executable?: string;
      args?: string[];
      ifFileExists?: string;
    }[];
  };
}

function initAndRead(repo: string): InitConfigShape {
  const result = runCli(initFlags, repo);
  expectCliSuccess(result);
  return JSON.parse(
    readFileSync(path.join(repo, ".factory/config.json"), "utf8"),
  ) as InitConfigShape;
}

function writePackage(repo: string, value: unknown): void {
  writeFileSync(
    path.join(repo, "package.json"),
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
}

describe("init package-manager and base-branch detection", () => {
  test("detects Yarn v1 lockfile setup and verify invocation", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "yarn-v1", scripts: { verify: "node test.js" } });
    writeFileSync(path.join(repo, "yarn.lock"), "# yarn lockfile v1\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("yarn verify");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "yarn",
      args: ["install", "--frozen-lockfile"],
      ifFileExists: "yarn.lock",
    });
  });

  test("detects modern Yarn immutable installs from packageManager metadata", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "yarn-modern",
      packageManager: "yarn@4.5.0",
      scripts: { verify: "node test.js" },
    });
    writeFileSync(path.join(repo, "yarn.lock"), "__metadata:\n  version: 8\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("yarn verify");
    expect(config.worktree?.setupCommands?.[0]?.args).toEqual(["install", "--immutable"]);
  });

  test("detects Bun text lockfiles", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "bun-text",
      packageManager: "bun@1.2.0",
      scripts: { verify: "bun test" },
    });
    writeFileSync(path.join(repo, "bun.lock"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("bun run verify");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "bun",
      args: ["install", "--frozen-lockfile"],
      ifFileExists: "bun.lock",
    });
  });

  test("detects Bun binary lockfiles", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "bun-binary", scripts: { verify: "bun test" } });
    writeFileSync(path.join(repo, "bun.lockb"), "binary-ish\n");
    const config = initAndRead(repo);
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "bun",
      ifFileExists: "bun.lockb",
    });
  });

  test("does not infer setup when a non-npm packageManager lacks its matching lockfile", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "mismatched-manager",
      packageManager: "pnpm@9.15.0",
      scripts: { verify: "node test.js" },
    });
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("pnpm run verify");
    expect(config.worktree?.setupCommands ?? []).toEqual([]);
  });

  test("malformed package.json still permits lockfile-only npm setup detection", () => {
    const repo = createGitRepo();
    writePackage(repo, "{not json\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand ?? "").toBe("");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "npm",
      args: ["ci"],
      ifFileExists: "package-lock.json",
    });
  });

  test("uses master as the base branch when main is absent", () => {
    const repo = createGitRepo();
    git(repo, ["branch", "-m", "master"]);
    const config = initAndRead(repo);
    expect(config.baseBranch).toBe("master");
  });

  test("prefers the configured remote HEAD over local main/master fallback", () => {
    const repo = createGitRepo();
    git(repo, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    git(repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    const config = initAndRead(repo);
    expect(config.baseBranch).toBe("trunk");
  });
});
