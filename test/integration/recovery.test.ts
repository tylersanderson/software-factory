import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryLockPath } from "../../src/core/lock.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { writeOperationJournal } from "../../src/sync/journal.js";
import { backupProjectFile } from "../../src/sync/backup.js";
import { recoverProject } from "../../src/sync/recover.js";
import { syncProject } from "../../src/sync/sync-project.js";
import {
  cleanupTempDirs,
  createGitRepo,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("operation recovery and locking", () => {
  test("recover explains an interrupted operation before explicit force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    writeOperationJournal(repo, "sync", ["update .factory/context.md"], {
      force: false,
      packageScripts: false,
    });

    const inspection = recoverProject(repo);
    expect(inspection.status).toBe("requires-force");
    expect(inspection.message).toContain(`npx --yes sfactory@${packageVersion()} recover --force`);
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(true);
  });

  test("recover --force repairs managed files and backs up local edits", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    const context = path.join(repo, ".factory", "context.md");
    writeFileSync(context, "operator edited during crash\n");
    writeOperationJournal(repo, "sync", ["update .factory/context.md"], {
      force: false,
      packageScripts: false,
    });

    const recovered = recoverProject(repo, { force: true });
    expect(recovered.status).toBe("recovered");
    expect(recovered.result?.conflicts).toEqual([]);
    expect(readFileSync(context, "utf8")).toContain("sfactory");
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "backups"))).toBe(true);
  });

  test("new mutations refuse to overwrite interrupted recovery state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeOperationJournal(repo, "sync", ["update .factory/context.md"], {
      force: false,
      packageScripts: false,
    });
    try {
      syncProject(repo);
      expect.unreachable("sync should require explicit recovery first");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("RECOVERY_REQUIRED");
    }
    expect(readFileSync(path.join(repo, ".factory", "operation-journal.json"), "utf8")).toContain(
      '"operation": "sync"',
    );
  });

  test("recover --force reconstructs a missing config from a recorded init payload", () => {
    const repo = createGitRepo();
    writeOperationJournal(repo, "init", ["write .factory/config.json"], {
      force: false,
      packageScripts: false,
      installGitHook: false,
      templates: false,
      config: { schemaVersion: 1, baseBranch: "main" },
    });

    const recovered = recoverProject(repo, { force: true });
    expect(recovered.status).toBe("recovered");
    const configPath = path.join(repo, ".factory", "config.json");
    expect(existsSync(configPath)).toBe(true);
    expect(JSON.parse(readFileSync(configPath, "utf8")).baseBranch).toBe("main");
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
  });

  test("recover --force refuses legacy init journals that cannot reconstruct a missing config", () => {
    const repo = createGitRepo();
    writeOperationJournal(repo, "init", ["write .factory/config.json"], {
      force: false,
      packageScripts: false,
      installGitHook: false,
      templates: false,
    });

    expect(() => recoverProject(repo, { force: true })).toThrow(
      /did not record its intended config/,
    );
    expect(existsSync(path.join(repo, ".factory", "config.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(true);
  });

  test("recover --force completes recorded init hook installation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeOperationJournal(repo, "init", ["write .factory/config.json"], {
      force: false,
      packageScripts: false,
      installGitHook: true,
      templates: false,
    });

    const recovered = recoverProject(repo, { force: true });
    expect(recovered.status).toBe("recovered");
    expect(existsSync(path.join(repo, ".githooks", "pre-push"))).toBe(true);
    expect(readFileSync(path.join(repo, ".git", "config"), "utf8")).toContain(
      "hooksPath = .githooks",
    );
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
  });

  test("recover --force can complete an interrupted uninstall", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    writeOperationJournal(repo, "uninstall", ["remove .factory/context.md"], {
      force: true,
      includeConfig: false,
    });

    const recovered = recoverProject(repo, { force: true });
    expect(recovered.status).toBe("recovered");
    expect(existsSync(path.join(repo, ".factory", "runtime"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "config.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
  });

  test("corrupt operation journal fails closed with a structured error code", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    writeFileSync(path.join(repo, ".factory", "operation-journal.json"), "{corrupt\n");
    try {
      recoverProject(repo);
      expect.unreachable("corrupt journal should be rejected");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("JOURNAL_CORRUPT");
    }
  });

  test("public sync API rejects internal journal controls before touching recovery state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeOperationJournal(repo, "sync", ["update .factory/context.md"], {
      force: false,
      packageScripts: false,
    });

    expect(() =>
      syncProject(repo, {
        // @ts-expect-error journal controls are internal to init/recovery
        journalOperation: "uninstall",
      }),
    ).toThrow(/does not support option\(s\): journalOperation/);
    expect(readFileSync(path.join(repo, ".factory", "operation-journal.json"), "utf8")).toContain(
      '"operation": "sync"',
    );
  });

  test("an active mutation lock blocks concurrent sync", async () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
      stdio: "ignore",
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      });
      const lockDir = factoryLockPath(repo, "mutation");
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(
        path.join(lockDir, "lock.json"),
        JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }),
      );
      expect(() => syncProject(repo)).toThrow(/another sfactory operation/);
    } finally {
      child.kill("SIGKILL");
    }
  });

  test("a stale mutation lock is automatically reclaimed", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo).conflicts).toEqual([]);
    const lockDir = factoryLockPath(repo, "mutation");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      path.join(lockDir, "lock.json"),
      JSON.stringify({ pid: 99_999_999, startedAt: new Date().toISOString() }),
    );
    const result = syncProject(repo, { check: true });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(lockDir)).toBe(false);
  });

  test.skipIf(process.platform === "win32")(
    "backup writes reject a symlinked backup directory",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const outside = makeTempDir("sfactory-backup-outside-");
      symlinkSync(outside, path.join(repo, ".factory", "backups"));
      expect(() => backupProjectFile(repo, ".factory/config.json")).toThrow(/symlink/);
      expect(readdirSync(outside)).toEqual([]);
    },
  );
});
