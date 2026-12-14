import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface HooksFile {
  [eventName: string]: unknown;
}

const GUARD_COMMAND = 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/guard-exec.js"';
const SESSION_COMMAND = 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/session-start.js"';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function upsertHook(entries: unknown, command: string, matcher: string): unknown[] {
  const list: unknown[] = Array.isArray(entries) ? [...(entries as unknown[])] : [];
  const filtered = list.filter((entry) => {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) return true;
    return !entry.hooks.some(
      (hook) =>
        isRecord(hook) &&
        typeof hook.command === "string" &&
        hook.command.includes(".factory/runtime/hooks/"),
    );
  });
  filtered.push({
    matcher,
    hooks: [{ type: "command", command, timeout: 5 }],
  });
  return filtered;
}

export function renderHooksFile(projectRoot: string): string {
  const hooksPath = path.join(projectRoot, ".devin", "hooks.v1.json");
  let existing: HooksFile = {};
  if (existsSync(hooksPath)) {
    try {
      const parsed = JSON.parse(readFileSync(hooksPath, "utf8")) as unknown;
      if (isRecord(parsed)) existing = parsed;
    } catch {
      throw new Error(`cannot parse existing ${hooksPath}`);
    }
  }
  existing.PreToolUse = upsertHook(existing.PreToolUse, GUARD_COMMAND, "^exec$");
  existing.SessionStart = upsertHook(existing.SessionStart, SESSION_COMMAND, "");
  return `${JSON.stringify(existing, null, 2)}\n`;
}
