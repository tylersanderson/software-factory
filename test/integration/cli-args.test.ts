import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cleanupTempDirs, createGitRepo } from "../helpers/git-fixture.js";

const cli = path.resolve(process.cwd(), "dist/cli.js");

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
}

afterEach(() => cleanupTempDirs());

describe("CLI argument validation", () => {
  test("rejects unknown options for a command", () => {
    const repo = createGitRepo();
    const result = runCli(["sync", "--chcek"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown option");
    expect(result.stderr).toContain("--chcek");
  });

  test("rejects a missing value for --verify-command", () => {
    const repo = createGitRepo();
    const result = runCli(["init", "--yes", "--verify-command"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing value for --verify-command");
  });

  test("rejects conflicting boolean flag pairs", () => {
    const repo = createGitRepo();
    const result = runCli(["init", "--yes", "--install-git-hooks", "--no-install-git-hooks"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("conflicting options");
  });

  test("rejects non-numeric port arguments", () => {
    const repo = createGitRepo();
    for (const bad of ["abc", " ", "1.5", "0"]) {
      const result = runCli(["port", "issue", bad], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("positive integer");
    }
    const good = runCli(["port", "issue", "42"], repo);
    expect(good.status).toBe(0);
  });
});

describe("repo-root normalization", () => {
  test("init and doctor operate on the repository root when run from a subdirectory", () => {
    const repo = createGitRepo();
    const nested = path.join(repo, "src", "deep");
    mkdirSync(nested, { recursive: true });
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
      nested,
    );
    expect(init.status).toBe(0);
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/guard-exec.js"))).toBe(true);
    expect(existsSync(path.join(nested, ".factory/config.json"))).toBe(false);

    const doctor = runCli(["doctor", "--json"], nested);
    expect(doctor.status).toBe(0);
    expect((JSON.parse(doctor.stdout) as { ok: boolean }).ok).toBe(true);
  });

  test("init outside a git repository still fails", () => {
    const dir = path.dirname(createGitRepo());
    const outside = path.join(dir, "outside-repo");
    mkdirSync(outside, { recursive: true });
    const result = runCli(["init", "--yes"], outside);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not inside a git repository");
  });
});
