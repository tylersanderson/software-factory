import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { packageVersion } from "../../src/core/package-meta.js";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import {
  injectManagedFile,
  installManagedProject,
  readManagedManifest,
  setManifestVersion,
} from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

describe("managed installation upgrade and stale-tree behavior", () => {
  test("check reports a stale managed file without removing it and sync removes it", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const stalePath = ".factory/runtime/core/obsolete.js";
    injectManagedFile(repo, stalePath, "old managed runtime\n", { version: "0.0.0" });
    const absolute = path.join(repo, stalePath);

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain(stalePath);
    expect(check.actions.some((action) => action.includes(`remove stale managed file`))).toBe(true);
    expect(existsSync(absolute)).toBe(true);

    const result = syncProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(result.changed).toContain(stalePath);
    expect(existsSync(absolute)).toBe(false);
    expect(readManagedManifest(repo).files[stalePath]).toBeUndefined();
  });

  test("a user-modified stale managed file conflicts and is not deleted", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const stalePath = ".factory/runtime/core/obsolete.js";
    injectManagedFile(repo, stalePath, "old managed runtime\n", {
      modifyContent: "user modified runtime\n",
    });
    const absolute = path.join(repo, stalePath);

    const result = syncProject(repo);
    expect(result.conflicts.some((conflict) => conflict.includes(stalePath))).toBe(true);
    expect(readFileSync(absolute, "utf8")).toBe("user modified runtime\n");
  });

  test("force removes a user-modified stale managed file only after backing it up", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const stalePath = ".factory/runtime/core/obsolete.js";
    injectManagedFile(repo, stalePath, "old managed runtime\n", {
      modifyContent: "user modified runtime\n",
    });

    const result = syncProject(repo, { force: true });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, stalePath))).toBe(false);
    const backupRoot = path.join(repo, ".factory", "backups", ".factory", "runtime", "core");
    expect(existsSync(backupRoot)).toBe(true);
    const backupName = readdirSync(backupRoot).find(
      (name) => name.startsWith("obsolete.js.") && name.endsWith(".bak"),
    );
    expect(backupName).toBeDefined();
    expect(readFileSync(path.join(backupRoot, backupName!), "utf8")).toBe(
      "user modified runtime\n",
    );
  });

  test("unknown content inside a managed runtime tree conflicts rather than being deleted", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const userPath = path.join(repo, ".factory/runtime/core/user-notes.js");
    writeFileSync(userPath, "user authored\n");

    const result = syncProject(repo);
    expect(
      result.conflicts.some((conflict) => conflict.includes(".factory/runtime/core/user-notes.js")),
    ).toBe(true);
    expect(readFileSync(userPath, "utf8")).toBe("user authored\n");
  });

  test("disabling targets preserves user-authored content inside a managed skill tree", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const userPath = path.join(repo, ".agents/skills/factory-run/local-notes.md");
    mkdirSync(path.dirname(userPath), { recursive: true });
    writeFileSync(userPath, "project-local notes\n");
    writeFactoryConfig(repo, {
      agents: { targets: [], hooks: false, skills: false, instructions: false },
    });

    const result = syncProject(repo);
    expect(
      result.conflicts.some((conflict) =>
        conflict.includes(".agents/skills/factory-run/local-notes.md"),
      ),
    ).toBe(true);
    expect(readFileSync(userPath, "utf8")).toBe("project-local notes\n");
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);
  });

  test("an older manifest version is accepted and rewritten to the installing package version", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    setManifestVersion(repo, "0.0.0");

    const result = syncProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(readManagedManifest(repo).version).toBe(packageVersion());
  });
});
