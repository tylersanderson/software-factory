import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { uninstallProject } from "../../src/sync/uninstall.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";
import { syncProject } from "../../src/sync/sync-project.js";

afterEach(() => cleanupTempDirs());

describe("uninstallProject", () => {
  test("removes generated integration while preserving project config by default", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "consumer" }));
    const installed = syncProject(repo, { installGitHook: true, packageScripts: true });
    expect(installed.conflicts).toEqual([]);
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    expect(existsSync(path.join(repo, ".factory/runtime"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);

    const dryRun = uninstallProject(repo, { dryRun: true });
    expect(dryRun.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);

    const removed = uninstallProject(repo);
    expect(removed.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/runtime"))).toBe(false);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".githooks/pre-push"))).toBe(false);
    expect(readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8")).not.toContain(
      ".factory/runtime/hooks/",
    );
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).not.toContain("factory:worktree");
    expect(() => git(repo, ["config", "--get", "core.hooksPath"])).toThrow();
  });

  test("preserves customized package aliases without blocking uninstall", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "consumer" }));
    expect(syncProject(repo, { packageScripts: true }).conflicts).toEqual([]);
    const packagePath = path.join(repo, "package.json");
    const customized = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts: Record<string, string>;
    };
    customized.scripts["factory:worktree"] = "custom-factory-command";
    writeFileSync(packagePath, `${JSON.stringify(customized, null, 2)}\n`);

    const result = uninstallProject(repo);
    expect(result.conflicts).toEqual([]);
    const finalPackage = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(finalPackage.scripts?.["factory:worktree"]).toBe("custom-factory-command");
    expect(finalPackage.scripts?.["factory:worktree:pr"]).toBeUndefined();
  });

  test("removes config only with explicit include-config", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const result = uninstallProject(repo, { includeConfig: true });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(false);
  });
});
