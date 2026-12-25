import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { packageVersion } from "../../src/core/package-meta.js";
import { syncProject } from "../../src/sync/sync-project.js";
import { hashContent } from "../../src/sync/write-files.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import {
  injectManagedFile,
  installManagedProject,
  readManagedManifest,
  setManifestVersion,
  writeManagedManifest,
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

  test("an older manifest version with unchanged content is not drift and sync refreshes the stamp", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    setManifestVersion(repo, "0.0.0");

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toEqual([]);
    expect(check.actions.some((action) => action.includes("managed install metadata"))).toBe(false);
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

  test("an older manifest version with stale content is content drift", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    setManifestVersion(repo, "0.0.0");
    const stalePath = ".factory/runtime/core/obsolete.js";
    injectManagedFile(repo, stalePath, "old managed runtime\n", { version: "0.0.0" });

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain(stalePath);
    expect(check.changed).not.toContain(".factory/manifest.json");
  });

  test("a matching manifest version produces no provenance drift", () => {
    const repo = createGitRepo();
    installManagedProject(repo);

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).not.toContain(".factory/manifest.json");
    expect(check.actions.some((action) => action.includes("managed install metadata"))).toBe(false);
  });

  test.each([".agents/skills/factory-run/SKILL.md", ".factory/.gitignore"])(
    "check reports and sync repairs a stale manifest hash without touching unchanged file %s",
    (managedPath) => {
      const repo = createGitRepo();
      installManagedProject(repo);
      const absolute = path.join(repo, managedPath);
      const originalContent = readFileSync(absolute, "utf8");
      const manifest = readManagedManifest(repo);
      manifest.files[managedPath] = "0".repeat(64);
      writeManagedManifest(repo, manifest);

      const check = syncProject(repo, { check: true });
      expect(check.conflicts).toEqual([]);
      expect(check.changed).toContain(".factory/manifest.json");
      expect(check.changed).not.toContain(managedPath);
      expect(readFileSync(absolute, "utf8")).toBe(originalContent);
      expect(readManagedManifest(repo).files[managedPath]).toBe("0".repeat(64));

      const repaired = syncProject(repo);
      expect(repaired.conflicts).toEqual([]);
      expect(repaired.changed).toContain(".factory/manifest.json");
      expect(repaired.changed).not.toContain(managedPath);
      expect(readFileSync(absolute, "utf8")).toBe(originalContent);
      expect(readManagedManifest(repo).files[managedPath]).toBe(hashContent(originalContent));

      const cleanCheck = syncProject(repo, { check: true });
      expect(cleanCheck.conflicts).toEqual([]);
      expect(cleanCheck.changed).toEqual([]);
    },
  );

  test("ordinary managed content updates are not reported as unchanged-file manifest repair", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const managedPath = ".agents/skills/factory-run/SKILL.md";
    const absolute = path.join(repo, managedPath);
    writeFileSync(absolute, "old managed content\n");
    const manifest = readManagedManifest(repo);
    manifest.files[managedPath] = hashContent("old managed content\n");
    writeManagedManifest(repo, manifest);

    const check = syncProject(repo, { check: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain(managedPath);
    expect(check.actions.some((action) => action.includes("unchanged file"))).toBe(false);

    const repaired = syncProject(repo);
    expect(repaired.conflicts).toEqual([]);
    expect(repaired.changed).toContain(managedPath);
    expect(repaired.actions.some((action) => action.includes("unchanged file"))).toBe(false);
  });

  test("wrong package identity and malformed manifest versions fail closed", () => {
    for (const mutate of [
      { package: "@tylersanderson/forked-sfactory", version: packageVersion() },
      { package: "sfactory", version: "0.1.0+build.1" },
      { package: "sfactory", version: "0.1.0-alpha.01" },
      { package: "sfactory", version: "not-semver" },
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

describe("self-healing host hook upgrades", () => {
  function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value !== null && typeof value === "object") {
      return `{${Object.keys(value as Record<string, unknown>)
        .sort()
        .map(
          (key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`,
        )
        .join(",")}}`;
    }
    return JSON.stringify(value) ?? "undefined";
  }
  function stableHash(value: unknown): string {
    return createHash("sha256").update(stableJson(value)).digest("hex");
  }

  test("sync records generated hook fingerprints in the manifest", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const manifest = readManagedManifest(repo);
    const recorded = manifest.hooks?.[".devin/hooks.v1.json"];
    expect(Array.isArray(recorded)).toBe(true);
    expect(recorded?.length).toBeGreaterThan(0);
    expect((recorded ?? []).every((hash) => /^[a-f0-9]{64}$/.test(hash))).toBe(true);
  });

  test("a recorded older generated shape upgrades cleanly without force", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const legacy = JSON.parse(readFileSync(hookPath, "utf8"));
    // Simulate a legacy generated shape no current version produces.
    legacy.PreToolUse[0].hooks[0].timeout = 10;
    legacy.SessionStart[0].hooks[0].timeout = 10;
    writeFileSync(hookPath, `${JSON.stringify(legacy, null, 2)}\n`);
    const manifest = readManagedManifest(repo);
    const hashes = new Set<string>();
    for (const group of [legacy.PreToolUse[0], legacy.SessionStart[0]]) {
      hashes.add(stableHash(group));
      for (const hook of group.hooks) hashes.add(stableHash(hook));
    }
    manifest.hooks = { ".devin/hooks.v1.json": [...hashes].sort() };
    writeManagedManifest(repo, manifest);

    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const upgraded = JSON.parse(readFileSync(hookPath, "utf8"));
    expect(upgraded.PreToolUse[0].hooks[0].timeout).toBe(5);
    expect(upgraded.PreToolUse[0].hooks[0].command).toContain(
      ".factory/runtime/hooks/host-hook.js",
    );
  });

  test("a user-modified recorded-shape entry still conflicts without force", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
    hooks.PreToolUse[0].hooks[0].timeout = 99;
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);

    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
  });

  test("pure-factory groups with a modified wrapper conflict even when hooks are recognized", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
    // The hook entry itself is canonical (and hash-recorded), but the user
    // customized the group wrapper matcher.
    hooks.PreToolUse[0].matcher = "^exec|shell$";
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);

    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
    const forced = syncProject(repo, { packageScripts: false, force: true });
    expect(forced.conflicts).toEqual([]);
    const upgraded = JSON.parse(readFileSync(hookPath, "utf8"));
    expect(
      upgraded.PreToolUse.some((group: { matcher?: string }) => group.matcher === "^exec$"),
    ).toBe(true);
  });

  test("user-authored hooks sharing a factory group survive shape upgrades", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const legacy = JSON.parse(readFileSync(hookPath, "utf8"));
    legacy.PreToolUse[0].hooks[0].timeout = 10;
    legacy.PreToolUse[0].hooks.push({ type: "command", command: "echo user-hook" });
    writeFileSync(hookPath, `${JSON.stringify(legacy, null, 2)}\n`);
    const manifest = readManagedManifest(repo);
    const hashes = new Set<string>();
    for (const hook of [legacy.PreToolUse[0].hooks[0], legacy.SessionStart[0].hooks[0]]) {
      hashes.add(stableHash(hook));
    }
    hashes.add(stableHash(legacy.SessionStart[0]));
    manifest.hooks = { ".devin/hooks.v1.json": [...hashes].sort() };
    writeManagedManifest(repo, manifest);

    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const upgraded = JSON.parse(readFileSync(hookPath, "utf8"));
    const userGroup = upgraded.PreToolUse.find((group: { hooks: { command?: string }[] }) =>
      group.hooks.some((hook) => hook.command === "echo user-hook"),
    );
    expect(userGroup).toBeDefined();
    expect(
      userGroup.hooks.some((hook: { command?: string }) =>
        hook.command?.includes(".factory/runtime/hooks/host-hook.js"),
      ),
    ).toBe(false);
    expect(
      upgraded.PreToolUse.some((group: { hooks: { command?: string }[] }) =>
        group.hooks.some(
          (hook) => hook.command === "node .factory/runtime/hooks/host-hook.js devin guard",
        ),
      ),
    ).toBe(true);
  });

  test("corrupt hook fingerprints in the manifest fail closed", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const manifest = readManagedManifest(repo);
    manifest.hooks = { ".devin/hooks.v1.json": ["not-a-sha256"] };
    writeManagedManifest(repo, manifest);
    expect(() => syncProject(repo, { check: true })).toThrow(/factory manifest is invalid/);
  });
});

describe("pre-fingerprint manifest compatibility", () => {
  test("a 0.1.0-style manifest without a hooks field loads and syncs cleanly", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    const manifest = readManagedManifest(repo);
    delete manifest.hooks;
    writeManagedManifest(repo, manifest);

    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    // Unmodified canonical hook entries are recognized even without recorded
    // fingerprints, and the manifest is rewritten with fingerprints.
    expect(readManagedManifest(repo).hooks?.[".devin/hooks.v1.json"]?.length).toBeGreaterThan(0);
    const check = syncProject(repo, { check: true });
    expect(check.changed).toEqual([]);
  });
});
