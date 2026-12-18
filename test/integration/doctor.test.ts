import { writeFileSync } from "node:fs";
import { syncProject } from "../../src/sync/sync-project.js";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runDoctor } from "../../src/cli/doctor.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function check(report: ReturnType<typeof runDoctor>, name: string) {
  const found = report.checks.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

describe("doctor security checks", () => {
  test("accepts a tracked non-secret template copied to an ignored destination", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "API_TOKEN=<your-token-here>\n");
    writeFileSync(path.join(repo, ".gitignore"), ".env.local\n");
    git(repo, ["add", ".env.example", ".gitignore"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    expect(check(report, "copy file safety").ok).toBe(true);
  });

  test("warns for unignored copy destinations and untracked sources", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    const copySafety = check(report, "copy file safety");
    expect(copySafety.ok).toBe(false);
    expect(copySafety.detail).toContain("destination is not ignored");
    expect(copySafety.detail).toContain("source is not tracked");
  });

  test("warns when a copy source appears to contain a real secret", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "API_TOKEN=actual-secret-value-123\n");
    writeFileSync(path.join(repo, ".gitignore"), ".env.local\n");
    git(repo, ["add", ".env.example", ".gitignore"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    expect(check(report, "copy file safety").detail).toContain("non-placeholder secret");
  });

  test("warns for sensitive passEnv and explicit shell setup", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        setupCommands: [{ shellCommand: "npm ci", passEnv: ["NPM_TOKEN"] }],
      },
    });
    const report = runDoctor(repo);
    expect(check(report, "setup environment").detail).toContain("NPM_TOKEN");
    expect(check(report, "setup shell usage").ok).toBe(false);
  });

  test("probes generated host guard execution for configured targets", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: true, instructions: true },
    });
    const synced = syncProject(repo, { packageScripts: false });
    expect(synced.conflicts).toEqual([]);
    const report = runDoctor(repo);
    expect(check(report, "agent hook probe: claude").ok).toBe(true);
  });

  test("reports injected Windows UNC and long-path advisories without failing doctor", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "\\\\server\\share\\repo",
      representativeWorktreePath: `C:\\${"very-long-directory-name\\".repeat(12)}repo`,
      gitLongPaths: false,
    });
    const unc = check(report, "windows UNC path");
    const longPaths = check(report, "windows long paths");
    expect(unc.ok).toBe(false);
    expect(unc.required).toBe(false);
    expect(unc.detail).toContain("UNC path");
    expect(longPaths.ok).toBe(false);
    expect(longPaths.required).toBe(false);
    expect(longPaths.detail).toContain("core.longpaths");
  });

  test("parses git boolean forms for core.longpaths", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["config", "core.longpaths", "yes"]);
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: "C:\\src\\repo-wt-1",
    });
    expect(check(report, "windows long paths").ok).toBe(true);
  });

  test("uses the injected git long-path query for Windows compatibility output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    let queried = false;
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: "C:\\src\\repo-wt-1",
      readGitLongPaths: () => {
        queried = true;
        return true;
      },
    });
    expect(queried).toBe(true);
    expect(check(report, "windows long paths").ok).toBe(true);
  });

  test("warns explicitly for legacy flags, host execution, and advisory lifecycle compatibility posture", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "advisory",
        prExceptionMode: "legacy-flags",
        prExecutionMode: "host",
        strictCommandPolicy: true,
      },
    });
    const report = runDoctor(repo);
    expect(check(report, "lifecycle enforcement").detail).toContain("advisory");
    expect(check(report, "PR exception mode").detail).toContain("legacy direct");
    expect(check(report, "PR execution mode").detail).toContain("host execution");
    expect(check(report, "PR exception mode").ok).toBe(false);
    expect(check(report, "PR execution mode").ok).toBe(false);
  });

  test("reports strict lifecycle, artifact approval, isolation posture, and sensitive env names without values", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["human-operator"],
        prExceptionMode: "artifact",
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
      isolation: { provider: "none" },
    });
    const variable = "FACTORY_TEST_SECRET_TOKEN";
    const value = "doctor-secret-value-that-must-not-leak";
    const prior = process.env[variable];
    process.env[variable] = value;
    try {
      const report = runDoctor(repo);
      expect(check(report, "lifecycle enforcement").detail).toContain("strict");
      expect(check(report, "lifecycle actor provenance").detail).toContain("human-operator");
      expect(check(report, "PR exception mode").detail).toContain("artifact");
      expect(check(report, "PR execution mode").detail).toContain("isolation");
      expect(check(report, "isolation provider").detail).toContain("none");
      const ambient = check(report, "ambient sensitive environment");
      expect(ambient.detail).toContain(variable);
      expect(JSON.stringify(report)).not.toContain(value);
      expect(check(report, "external merge enforcement").detail).toMatch(/unknown|verify/i);
    } finally {
      if (prior === undefined) delete process.env[variable];
      else process.env[variable] = prior;
    }
  });

  test("warns when core.hooksPath is checkout-controlled", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    const report = runDoctor(repo);
    const hooks = check(report, "git hooks trust");
    expect(hooks.ok).toBe(false);
    expect(hooks.detail).toContain("checkout-controlled");
  });
});
