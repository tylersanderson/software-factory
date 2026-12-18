import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

const hookDir = path.resolve(process.cwd(), "dist/hooks");

function runHook(name: string, input: unknown, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [path.join(hookDir, name)], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

afterEach(() => cleanupTempDirs());

describe("hook executables", () => {
  test("CLI guard-exec propagates the block exit status", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(
      ["guard-exec"],
      repo,
      JSON.stringify({ tool_input: { command: "gh pr merge 1", workdir: repo } }),
    );
    expect(result.status).toBe(2);
    const payload = JSON.parse(result.stdout) as { decision: string; reason: string };
    expect(payload.decision).toBe("block");
    expect(payload.reason).toContain("human-only");
  });

  test("guard-exec blocks merge with Devin hook JSON and exit 2", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "gh pr merge 1", workdir: repo } },
      { DEVIN_PROJECT_DIR: repo },
    );
    expect(result.status).toBe(2);
    const payload = JSON.parse(result.stdout) as { decision: string; reason: string };
    expect(payload.decision).toBe("block");
    expect(payload.reason).toContain("human-only");
  });

  test("guard-exec allows ordinary commands with exit 0", () => {
    const repo = createGitRepo();
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "npm run verify", workdir: repo } },
      { DEVIN_PROJECT_DIR: repo },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test("guard-exec loads config from the repository root for nested workdirs", () => {
    const repo = createGitRepo();
    git(repo, ["branch", "-m", "trunk"]);
    writeFactoryConfig(repo, { baseBranch: "trunk" });
    const nested = path.join(repo, "src", "deep");
    mkdirSync(nested, { recursive: true });
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "git commit -m x", workdir: nested } },
      { DEVIN_PROJECT_DIR: nested },
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct commits to 'trunk' are blocked");
  });

  test("guard-exec loads config from the trusted primary checkout for linked worktrees", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["add", ".factory/config.json"]);
    git(repo, ["commit", "-qm", "add factory config"]);
    git(repo, ["branch", "feature"]);
    const linked = path.join(path.dirname(repo), "linked-config-worktree");
    git(repo, ["worktree", "add", "-q", linked, "feature"]);
    writeFactoryConfig(linked, { baseBranch: "not-main" });
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "git push origin main", workdir: linked } },
      { DEVIN_PROJECT_DIR: linked },
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct pushes to 'main' are blocked");
  });

  test("guard-exec uses DEVIN_PROJECT_DIR when the payload has no workdir", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const subdir = path.join(repo, "sub");
    mkdirSync(subdir, { recursive: true });
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "cd sub && git -C .. commit -m x" } },
      { DEVIN_PROJECT_DIR: repo },
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Direct commits to 'main' are blocked");
  });

  test("guard-exec fails closed when project config is malformed", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".factory", "config.json"), "{not json\n");
    const result = runHook(
      "guard-exec.js",
      { tool_input: { command: "npm run verify", workdir: repo } },
      { DEVIN_PROJECT_DIR: repo },
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('"decision":"block"');
    expect(result.stdout).toContain("Repair .factory/config.json");
  });

  test("legacy guard-exec fails closed for malformed input", () => {
    const result = spawnSync(process.execPath, [path.join(hookDir, "guard-exec.js")], {
      input: "not json",
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('"decision":"block"');
    expect(result.stdout).toContain("guard unavailable");
  });

  test("legacy guard-exec fails closed when the command payload is missing", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHook("guard-exec.js", { tool_input: {} }, { DEVIN_PROJECT_DIR: repo });
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('"decision":"block"');
  });

  test("session-start emits Devin additional context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const result = runHook("session-start.js", {}, { DEVIN_PROJECT_DIR: repo });
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(payload.hookSpecificOutput.additionalContext).toContain("primary worktree");
    expect(payload.hookSpecificOutput.additionalContext).toContain("Missing .env.local");
  });

  test("session-start fully flushes large non-TTY JSON output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: Array.from({ length: 500 }, (_, index) => ({
          from: `.env${index}.example`,
          to: `.env${index}`,
        })),
      },
    });
    const result = runHook("session-start.js", {}, { DEVIN_PROJECT_DIR: repo });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(65_536);
    expect(result.stdout.endsWith("}\n")).toBe(true);
    const payload = JSON.parse(result.stdout) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(payload.hookSpecificOutput.additionalContext).toContain("Missing .env499");
  });
});

describe("installed CLI fixture behavior", () => {
  test("init writes config and doctor passes in a fixture repository", () => {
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
  });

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
