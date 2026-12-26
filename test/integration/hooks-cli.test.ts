import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "../helpers/cli.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

const hookDir = path.resolve(process.cwd(), "dist/hooks");

function runHook(name: string, input: unknown, env: NodeJS.ProcessEnv = {}, args: string[] = []) {
  return spawnSync(process.execPath, [path.join(hookDir, name), ...args], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

afterEach(() => cleanupTempDirs());

describe("host hook config resolution through the installed runtime", () => {
  test("host guard loads config from the repository root for nested workdirs", () => {
    const repo = createGitRepo();
    git(repo, ["branch", "-m", "trunk"]);
    writeFactoryConfig(repo, { baseBranch: "trunk" });
    const nested = path.join(repo, "src", "deep");
    mkdirSync(nested, { recursive: true });
    const result = runHook(
      "host-hook.js",
      { tool_input: { command: "git commit -m x", workdir: nested } },
      { DEVIN_PROJECT_DIR: nested },
      ["devin", "guard"],
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct commits to 'trunk' are blocked");
  });

  test("host guard loads config from the trusted primary checkout for linked worktrees", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["add", ".factory/config.json"]);
    git(repo, ["commit", "-qm", "add factory config"]);
    git(repo, ["branch", "feature"]);
    const linked = path.join(path.dirname(repo), "linked-config-worktree");
    git(repo, ["worktree", "add", "-q", linked, "feature"]);
    writeFactoryConfig(linked, { baseBranch: "not-main" });
    const result = runHook(
      "host-hook.js",
      { tool_input: { command: "git push origin main", workdir: linked } },
      { DEVIN_PROJECT_DIR: linked },
      ["devin", "guard"],
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct pushes to 'main' are blocked");
  });

  test("host guard uses DEVIN_PROJECT_DIR when the payload has no workdir", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const subdir = path.join(repo, "sub");
    mkdirSync(subdir, { recursive: true });
    const result = runHook(
      "host-hook.js",
      { tool_input: { command: "cd sub && git -C .. commit -m x" } },
      { DEVIN_PROJECT_DIR: repo },
      ["devin", "guard"],
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct commits to 'main' are blocked");
  });
});

describe("installed CLI fixture behavior", () => {
  test(
    "init writes config and doctor passes in a fixture repository",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      const init = runCli(
        [
          "init",
          "--yes",
          "--verify-command",
          "npm run verify",
          "--no-install-git-hooks",
          "--no-templates",
          "--skip-package-scripts",
        ],
        repo,
      );
      expect(init.status).toBe(0);
      expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
      const doctor = runCli(["doctor", "--json"], repo);
      expect(doctor.status).toBe(0);
      const report = JSON.parse(doctor.stdout) as { ok: boolean };
      expect(report.ok).toBe(true);

      const secondInit = runCli(
        [
          "init",
          "--yes",
          "--verify-command",
          "npm run verify",
          "--no-install-git-hooks",
          "--no-templates",
        ],
        repo,
      );
      expect(secondInit.status).toBe(1);
      expect(secondInit.stderr).toContain("already exists");
    },
  );

  test("init does not write config or hooksPath when the pre-push hook conflicts", () => {
    const repo = createGitRepo();
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    writeFileSync(path.join(repo, ".githooks/pre-push"), "#!/usr/bin/env bash\necho custom\n");
    const init = runCli(
      [
        "init",
        "--yes",
        "--verify-command",
        "npm run verify",
        "--install-git-hooks",
        "--no-templates",
        "--skip-package-scripts",
      ],
      repo,
    );
    expect(init.status).toBe(1);
    expect(init.stderr).toContain(".githooks/pre-push");
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(false);
    const hooksPath = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(hooksPath.status).not.toBe(0);
  });
});
