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

  test("an older manifest version produces explicit provenance drift and is rewritten by sync", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    setManifestVersion(repo, "0.0.0");

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain(".factory/manifest.json");
    expect(
      check.actions.some((action) =>
        action.includes(`update managed install metadata 0.0.0 -> ${packageVersion()}`),
      ),
    ).toBe(true);
    expect(readManagedManifest(repo).version).toBe("0.0.0");

    const result = syncProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(result.changed).toContain(".factory/manifest.json");
    expect(
      result.actions.some((action) =>
        action.includes(`update managed install metadata 0.0.0 -> ${packageVersion()}`),
      ),
    ).toBe(true);
    expect(readManagedManifest(repo).version).toBe(packageVersion());
  });

  test("a matching manifest version produces no provenance drift", () => {
    const repo = createGitRepo();
    installManagedProject(repo);

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).not.toContain(".factory/manifest.json");
    expect(check.actions.some((action) => action.includes("managed install metadata"))).toBe(false);
  });

  test("wrong package identity and malformed manifest versions fail closed", () => {
    for (const mutate of [
      { package: "@tylersanderson/forked-software-factory", version: packageVersion() },
      { package: "@tylersanderson/software-factory", version: "0.1.0+build.1" },
      { package: "@tylersanderson/software-factory", version: "0.1.0-alpha.01" },
      { package: "@tylersanderson/software-factory", version: "not-semver" },
    ]) {
      const repo = createGitRepo(mutate.version.replaceAll(/[^A-Za-z0-9]/g, "-"));
      installManagedProject(repo);
      const manifest = readManagedManifest(repo);
      manifest.package = mutate.package;
      manifest.version = mutate.version;
      writeFileSync(
        path.join(repo, ".factory", "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );

      expect(() => syncProject(repo, { check: true })).toThrow(/factory manifest is invalid/);
    }
  });
});
