import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "../core/json-util.js";
import { packageRoot } from "../core/package-meta.js";

export interface HooksFile {
  [eventName: string]: unknown;
}

const FACTORY_HOOK_MARKER = ".factory/runtime/hooks/";

function loadFactoryHookTemplate(): Record<string, unknown[]> {
  const templatePath = path.join(packageRoot(), "assets", "templates", "hooks.v1.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(templatePath, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read packaged hooks template ${templatePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!isRecord(parsed))
    throw new Error(`packaged hooks template is not an object: ${templatePath}`);
  const result: Record<string, unknown[]> = {};
  for (const [eventName, entries] of Object.entries(parsed)) {
    if (!Array.isArray(entries)) {
      throw new Error(`packaged hooks template event '${eventName}' is not an array`);
    }
    result[eventName] = entries;
  }
  return result;
}

function upsertFactoryEntries(entries: unknown, factoryEntries: unknown[]): unknown[] {
  const list: unknown[] = Array.isArray(entries) ? [...(entries as unknown[])] : [];
  const filtered: unknown[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) {
      filtered.push(entry);
      continue;
    }
    const remaining = entry.hooks.filter(
      (hook) =>
        !(
          isRecord(hook) &&
          typeof hook.command === "string" &&
          hook.command.includes(FACTORY_HOOK_MARKER)
        ),
    );
    if (remaining.length > 0) filtered.push({ ...entry, hooks: remaining });
  }
  filtered.push(...factoryEntries);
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
  const template = loadFactoryHookTemplate();
  for (const [eventName, factoryEntries] of Object.entries(template)) {
    existing[eventName] = upsertFactoryEntries(existing[eventName], factoryEntries);
  }
  return `${JSON.stringify(existing, null, 2)}\n`;
}
