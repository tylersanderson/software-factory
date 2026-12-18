import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeTempDir } from "./git-fixture.js";

export type SyncChildMode = "hold-lock" | "crash-after-journal";

export function spawnSyncChild(
  repo: string,
  mode: SyncChildMode,
  files: { ready: string; release?: string },
): ChildProcess {
  const dir = makeTempDir("software-factory-sync-child-");
  const script = path.join(dir, "sync-child.mjs");
  const distRoot = path.resolve(process.cwd(), "dist");
  const syncUrl = pathToFileURL(path.join(distRoot, "sync/sync-project.js")).href;
  const testingUrl = pathToFileURL(path.join(distRoot, "sync/test-hooks.js")).href;
  writeFileSync(
    script,
    `import { existsSync, writeFileSync } from "node:fs";
import { syncProject } from ${JSON.stringify(syncUrl)};
import { setSyncTestingHooks } from ${JSON.stringify(testingUrl)};
const [repo, mode, readyPath, releasePath] = process.argv.slice(2);
const waitSlice = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
setSyncTestingHooks({
  afterLockAcquired() {
    if (mode !== "hold-lock") return;
    writeFileSync(readyPath, "ready\\n");
    while (!existsSync(releasePath)) waitSlice();
  },
  afterOperationJournalWritten() {
    if (mode !== "crash-after-journal") return;
    writeFileSync(readyPath, "ready\\n");
    for (;;) waitSlice();
  },
});
try {
  const result = syncProject(repo);
  if (result.conflicts.length > 0) {
    console.error(result.conflicts.join("\\n"));
    process.exit(1);
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
}
`,
  );
  return spawn(
    process.execPath,
    [script, repo, mode, files.ready, ...(files.release ? [files.release] : [])],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

export function childIsRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

export async function waitForClose(child: ChildProcess, timeoutMs = 1_000): Promise<boolean> {
  if (!childIsRunning(child)) return true;
  return await new Promise((resolve) => {
    const onClose = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off("close", onClose);
      resolve(false);
    }, timeoutMs);
    child.once("close", onClose);
  });
}

export async function stopChild(child: ChildProcess): Promise<void> {
  if (!childIsRunning(child)) return;
  child.kill("SIGKILL");
  await waitForClose(child);
}

export async function waitForFile(filePath: string, timeoutMs = 5_000): Promise<void> {
  const { existsSync } = await import("node:fs");
  const started = Date.now();
  while (!existsSync(filePath)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${filePath}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function waitForExit(child: ChildProcess): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}
