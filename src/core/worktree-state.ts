import { createHash, randomUUID } from "node:crypto";
import { FactoryError } from "./errors.js";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { realPathSafe } from "./worktree-target.js";
import { WorktreePreparationState } from "./worktree-types.js";

export function writeFileAtomicBuffer(filePath: string, content: Buffer, mode?: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const temp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    let created = false;
    try {
      writeFileSync(temp, content, { ...(mode === undefined ? {} : { mode }), flag: "wx" });
      created = true;
      renameSync(temp, filePath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" && !created) continue;
      rmSync(temp, { force: true });
      throw error;
    }
  }
  throw new FactoryError(
    "WORKTREE_INVALID",
    `unable to create a unique temporary file for ${filePath}`,
  );
}

export function worktreeStatePath(primaryRoot: string, worktreeDir: string): string {
  const key = createHash("sha256").update(realPathSafe(worktreeDir)).digest("hex").slice(0, 24);
  return path.join(primaryRoot, ".factory", "worktree-state", `${key}.json`);
}

export function writeWorktreeState(
  primaryRoot: string,
  worktreeDir: string,
  state: Omit<WorktreePreparationState, "schemaVersion" | "updatedAt" | "path">,
): void {
  writeFileAtomicBuffer(
    worktreeStatePath(primaryRoot, worktreeDir),
    Buffer.from(
      `${JSON.stringify({ schemaVersion: 1, path: realPathSafe(worktreeDir), ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    ),
  );
}

export function readWorktreeState(
  primaryRoot: string,
  worktreeDir: string,
): WorktreePreparationState | null {
  try {
    if (!existsSync(worktreeStatePath(primaryRoot, worktreeDir))) return null;
    const parsed = JSON.parse(
      readFileSync(worktreeStatePath(primaryRoot, worktreeDir), "utf8"),
    ) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
      typeof (parsed as { copyComplete?: unknown }).copyComplete !== "boolean" ||
      typeof (parsed as { setupComplete?: unknown }).setupComplete !== "boolean" ||
      typeof (parsed as { path?: unknown }).path !== "string" ||
      !Array.isArray((parsed as { copiedFiles?: unknown }).copiedFiles) ||
      !Array.isArray((parsed as { setupCommands?: unknown }).setupCommands) ||
      ((parsed as { setupCommandKeys?: unknown }).setupCommandKeys !== undefined &&
        (!Array.isArray((parsed as { setupCommandKeys?: unknown }).setupCommandKeys) ||
          (parsed as { setupCommandKeys: unknown[] }).setupCommandKeys.some(
            (key) => typeof key !== "string",
          ))) ||
      ((parsed as { activeSetupCommandKey?: unknown }).activeSetupCommandKey !== undefined &&
        typeof (parsed as { activeSetupCommandKey?: unknown }).activeSetupCommandKey !== "string")
    ) {
      return null;
    }
    return parsed as WorktreePreparationState;
  } catch {
    return null;
  }
}
