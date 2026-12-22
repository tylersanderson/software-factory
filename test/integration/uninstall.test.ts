import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { uninstallProject } from "../../src/sync/uninstall.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";
import { syncProject, syncProjectWithInternalOptions } from "../../src/sync/sync-project.js";

afterEach(() => cleanupTempDirs());

describe("uninstallProject", () => {
  test("removes generated integration while preserving project config by default", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "consumer" }));
    const installed = syncProjectWithInternalOptions(repo, {
      installGitHook: true,
      packageScripts: true,
    });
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
    expect(existsSync(path.join(repo, ".prettierignore"))).toBe(false);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/.gitignore"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".githooks/pre-push"))).toBe(false);
    expect(readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8")).not.toContain(
      ".factory/runtime/hooks/",
    );
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).not.toContain(
      '"factory": "sfactory"',
    );
    expect(() => git(repo, ["config", "--get", "core.hooksPath"])).toThrow();
  });

  test("uninstall removes only the factory prettier ignore block", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".prettierignore"), "coverage/\n");
    expect(syncProject(repo).conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toContain(".factory/runtime/");

    const result = uninstallProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toBe("coverage/\n");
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
    customized.scripts["factory"] = "custom-factory-command";
    writeFileSync(packagePath, `${JSON.stringify(customized, null, 2)}\n`);

    const result = uninstallProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(
      result.actions.some(
        (action) => action.includes("customized and left in place") && action.includes("factory"),
      ),
    ).toBe(true);
    const finalPackage = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(finalPackage.scripts?.["factory"]).toBe("custom-factory-command");
  });

  test("refuses to remove an unmanaged user pre-push hook", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    writeFileSync(path.join(repo, ".githooks/pre-push"), "#!/bin/sh\necho user-hook\n", {
      mode: 0o755,
    });

    const result = uninstallProject(repo);
    expect(result.conflicts.some((item) => item.includes("not recorded as factory-managed"))).toBe(
      true,
    );
    expect(readFileSync(path.join(repo, ".githooks/pre-push"), "utf8")).toContain("user-hook");
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(true);
  });

  test("malformed config stops uninstall before ownership metadata is destroyed", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    writeFileSync(path.join(repo, ".factory", "config.json"), "{corrupt\n");

    expect(() => uninstallProject(repo)).toThrow(/CONFIG_INVALID|Failed to parse|Invalid/);
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);
  });

  test("force removal of a modified managed file leaves a backup", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    const context = path.join(repo, ".factory", "context.md");
    writeFileSync(context, "operator notes\n");

    const result = uninstallProject(repo, { force: true });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(context)).toBe(false);
    expect(result.actions.some((action) => action.includes("backup .factory/context.md"))).toBe(
      true,
    );
    expect(existsSync(path.join(repo, ".factory", "backups"))).toBe(true);
  });

  test("public uninstall API rejects internal journal and installer controls", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    expect(() =>
      uninstallProject(repo, {
        // @ts-expect-error journal controls are internal to recovery
        journalOperation: "uninstall",
      }),
    ).toThrow(/does not support option\(s\): journalOperation/);
    expect(() =>
      uninstallProject(repo, {
        // @ts-expect-error package script merging is a sync/init control, not an uninstall control
        packageScripts: true,
      }),
    ).toThrow(/does not support option\(s\): packageScripts/);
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
