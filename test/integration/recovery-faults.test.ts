import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryLockPath } from "../../src/core/lock.js";
import { expectCliFailure, expectCliSuccess, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import { installManagedProject } from "../helpers/managed-fixture.js";
import {
  childIsRunning,
  spawnSyncChild,
  stopChild,
  waitForClose,
  waitForExit,
  waitForFile,
} from "../helpers/sync-process.js";

afterEach(() => cleanupTempDirs());

function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  if (!child.pid) throw new Error("could not capture an exited child PID");
  return child.pid;
}

describe("real sync interruption and concurrent mutation locking", () => {
  test("a process killed after journal creation requires and accepts real recovery", async () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const ready = path.join(path.dirname(repo), "sync-child-ready");
    const child = spawnSyncChild(repo, "crash-after-journal", { ready });
    const exited = waitForExit(child);
    try {
      await waitForFile(ready);
      child.kill("SIGKILL");
      const result = await exited;
      if (process.platform === "win32") {
        expect(["SIGKILL", null]).toContain(result.signal);
      } else {
        expect(result.signal).toBe("SIGKILL");
      }

      expect(existsSync(path.join(repo, ".factory/operation-journal.json"))).toBe(true);
      const blocked = runCli(["sync"], repo);
      expectCliFailure(blocked, "RECOVERY_REQUIRED");

      const recovered = runCli(["recover", "--force"], repo);
      expectCliSuccess(recovered);
      expect(recovered.stdout).toContain("recovered interrupted sync");
      expect(existsSync(path.join(repo, ".factory/operation-journal.json"))).toBe(false);
      expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);
      expect(existsSync(factoryLockPath(repo, "mutation"))).toBe(false);
    } finally {
      await stopChild(child);
    }
  }, 15_000);

  test("a concurrent CLI mutation fails while another process holds the lock", async () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const ready = path.join(path.dirname(repo), "lock-holder-ready");
    const release = path.join(path.dirname(repo), "lock-holder-release");
    const holder = spawnSyncChild(repo, "hold-lock", { ready, release });
    const holderExit = waitForExit(holder);
    try {
      await waitForFile(ready);

      const challenger = runCli(["sync"], repo);
      expectCliFailure(challenger, "OPERATION_IN_PROGRESS");
      expect(challenger.stderr).toContain("another software-factory operation");

      writeFileSync(release, "release\n");
      const finished = await holderExit;
      expect(finished.stderr).toBe("");
      expect(finished.code).toBe(0);
      expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);
    } finally {
      if (childIsRunning(holder)) {
        if (!existsSync(release)) writeFileSync(release, "release\n");
        if (!(await waitForClose(holder))) await stopChild(holder);
      }
    }
  }, 15_000);
});

describe("lock metadata edge cases", () => {
  test("malformed young lock metadata fails closed instead of being deleted", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const lockDir = factoryLockPath(repo, "mutation");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(path.join(lockDir, "lock.json"), "{corrupt\n");

    const result = runCli(["sync"], repo);
    expectCliFailure(result, "OPERATION_IN_PROGRESS");
    expect(result.stderr).toContain("unknown process");
    expect(existsSync(lockDir)).toBe(true);
  });

  test("non-numeric young lock PID metadata fails closed instead of being deleted", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const lockDir = factoryLockPath(repo, "mutation");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      path.join(lockDir, "lock.json"),
      `${JSON.stringify({ pid: "not-a-number", startedAt: new Date().toISOString() })}\n`,
    );

    const result = runCli(["sync"], repo);
    expectCliFailure(result, "OPERATION_IN_PROGRESS");
    expect(existsSync(lockDir)).toBe(true);
  });

  test("a lock owned by a dead numeric PID is treated as stale even if timestamp parsing is unusual", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const lockDir = factoryLockPath(repo, "mutation");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      path.join(lockDir, "lock.json"),
      `${JSON.stringify({ pid: deadPid(), startedAt: new Date(Date.now() + 60_000).toISOString() })}\n`,
    );

    const result = runCli(["sync"], repo);
    expectCliSuccess(result);
    expect(existsSync(lockDir)).toBe(false);
  });
});
