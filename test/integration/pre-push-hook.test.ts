import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { syncProjectWithInternalOptions } from "../../src/sync/sync-project.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

function shExecutable(): string | null {
  if (process.platform !== "win32") return "sh";
  const direct = spawnSync("sh", ["-c", "exit 0"], { stdio: "ignore" });
  if (direct.status === 0) return "sh";
  const where = spawnSync("where.exe", ["git"], { encoding: "utf8" });
  const gitPath = where.stdout.split(/\r?\n/).find(Boolean);
  if (gitPath) {
    const gitRoot = path.dirname(path.dirname(gitPath));
    const candidate = path.join(gitRoot, "usr", "bin", "sh.exe");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function shellPath(value: string): string {
  if (process.platform !== "win32") return value;
  return value
    .replace(/^([A-Za-z]):[\\]/, (_match, drive: string) => `/${drive.toLowerCase()}/`)
    .replaceAll("\\", "/");
}

function installHook(repo: string): string {
  writeFactoryConfig(repo);
  const result = syncProjectWithInternalOptions(repo, {
    installGitHook: true,
    packageScripts: false,
  });
  expect(result.conflicts).toEqual([]);
  git(repo, ["config", "core.hooksPath", ".githooks"]);
  return path.join(repo, ".githooks", "pre-push");
}

afterEach(() => {
  cleanupTempDirs();
});

describe("POSIX pre-push hook", () => {
  test("template uses POSIX sh syntax", () => {
    const template = readFileSync(path.resolve("assets/templates/pre-push"), "utf8");
    expect(template).toMatch(/^#!\/bin\/sh\n/);
    expect(template).toContain("set -eu");
    expect(template).not.toContain("pipefail");
    expect(template).not.toContain("[[");
  });

  test("evaluates stdin ref shapes through sh", () => {
    const sh = shExecutable();
    if (!sh) return;
    const repo = createGitRepo();
    const hook = installHook(repo);
    const zero = "0000000000000000000000000000000000000000";
    const base = spawnSync(sh, [shellPath(hook)], {
      encoding: "utf8",
      input: `refs/heads/main ${zero} refs/heads/main ${zero}\n`,
    });
    expect(base.status).toBe(1);
    expect(base.stderr).toContain("direct pushes to 'main' are blocked");

    const feature = spawnSync(sh, [shellPath(hook)], {
      encoding: "utf8",
      input: `refs/heads/feature ${zero} refs/heads/feature ${zero}\n`,
    });
    expect(feature.status).toBe(0);

    const escapeHatch = spawnSync(sh, [shellPath(hook)], {
      encoding: "utf8",
      env: { ...process.env, FACTORY_ALLOW_BASE_PUSH: "1" },
      input: `refs/heads/main ${zero} refs/heads/main ${zero}\n`,
    });
    expect(escapeHatch.status).toBe(0);
  });

  test("blocks an end-to-end base push and permits a feature push to a local bare remote", () => {
    const repo = createGitRepo();
    installHook(repo);
    const remoteParent = makeTempDir("software-factory-remote-parent-");
    const bare = path.join(remoteParent, "remote.git");
    mkdirSync(bare);
    git(bare, ["init", "--bare", "-q", "-b", "main"]);
    git(repo, ["remote", "add", "origin", bare]);

    const basePush = spawnSync("git", ["push", "origin", "main"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(basePush.status).not.toBe(0);
    expect(`${basePush.stdout}\n${basePush.stderr}`).toContain(
      "direct pushes to 'main' are blocked",
    );

    git(repo, ["checkout", "-q", "-b", "feature/example"]);
    writeFileSync(path.join(repo, "feature.txt"), "feature\n");
    git(repo, ["add", "feature.txt"]);
    git(repo, ["commit", "-qm", "feature change"]);
    const featurePush = spawnSync("git", ["push", "origin", "feature/example"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(featurePush.status, `${featurePush.stdout}\n${featurePush.stderr}`).toBe(0);
  });
});
