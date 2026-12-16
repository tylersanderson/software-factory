import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export type HookTarget = "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini";

export interface ExtractedHookCommand {
  command: string;
  args?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hookFilePath(target: HookTarget): string {
  switch (target) {
    case "devin":
      return ".devin/hooks.v1.json";
    case "claude":
      return ".claude/settings.json";
    case "codex":
      return ".codex/hooks.json";
    case "cursor":
      return ".cursor/hooks.json";
    case "windsurf":
      return ".windsurf/hooks.json";
    case "gemini":
      return ".gemini/settings.json";
  }
}

function findFactoryNestedCommand(entries: unknown): ExtractedHookCommand {
  if (!Array.isArray(entries)) throw new Error("nested hook entries are missing");
  for (const group of entries) {
    if (!isRecord(group) || !Array.isArray(group.hooks)) continue;
    for (const hook of group.hooks) {
      if (!isRecord(hook)) continue;
      if (
        typeof hook.command === "string" &&
        hook.command.includes(".factory/runtime/hooks/host-hook.js") &&
        hook.command.includes(" guard")
      ) {
        return { command: hook.command };
      }
      if (
        hook.command === "node" &&
        Array.isArray(hook.args) &&
        hook.args.some((arg) => String(arg).includes(".factory/runtime/hooks/host-hook.js")) &&
        hook.args.includes("guard")
      ) {
        return { command: hook.command, args: hook.args.map(String) };
      }
    }
  }
  throw new Error("factory guard hook entry is missing");
}

function findFactoryDirectCommand(entries: unknown): ExtractedHookCommand {
  if (!Array.isArray(entries)) throw new Error("direct hook entries are missing");
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.command !== "string") continue;
    if (entry.command.includes(".factory/runtime/hooks/host-hook.js")) {
      return { command: entry.command };
    }
  }
  throw new Error("factory direct guard hook entry is missing");
}

export function extractGeneratedGuardCommand(
  repo: string,
  target: HookTarget,
): ExtractedHookCommand {
  const parsed = JSON.parse(readFileSync(path.join(repo, hookFilePath(target)), "utf8")) as unknown;
  if (!isRecord(parsed)) throw new Error("generated host hook file is not an object");
  if (target === "cursor") {
    const hooks = isRecord(parsed.hooks) ? parsed.hooks : {};
    return findFactoryDirectCommand(hooks.beforeShellExecution);
  }
  if (target === "windsurf") {
    const hooks = isRecord(parsed.hooks) ? parsed.hooks : {};
    return findFactoryDirectCommand(hooks.pre_run_command);
  }
  const container = target === "devin" ? parsed : isRecord(parsed.hooks) ? parsed.hooks : {};
  const eventName = target === "gemini" ? "BeforeTool" : "PreToolUse";
  return findFactoryNestedCommand(container[eventName]);
}

export function guardPayload(target: HookTarget, repo: string, command: string): unknown {
  if (target === "cursor") return { command, cwd: repo };
  if (target === "windsurf") return { tool_info: { command_line: command, cwd: repo } };
  return { cwd: repo, tool_input: { command, workdir: repo } };
}

function expandRuntimeVariables(value: string, repo: string): string {
  return value
    .replaceAll("${CLAUDE_PROJECT_DIR}", repo)
    .replaceAll("$DEVIN_PROJECT_DIR", repo)
    .replaceAll("$GEMINI_PROJECT_DIR", repo);
}

export function executeGeneratedGuard(
  repo: string,
  target: HookTarget,
  command: string,
): SpawnSyncReturns<string> {
  const extracted = extractGeneratedGuardCommand(repo, target);
  const input = JSON.stringify(guardPayload(target, repo, command));
  const env = {
    ...process.env,
    DEVIN_PROJECT_DIR: repo,
    CLAUDE_PROJECT_DIR: repo,
    GEMINI_PROJECT_DIR: repo,
  };
  if (extracted.args) {
    const args = extracted.args.map((arg) => expandRuntimeVariables(arg, repo));
    return spawnSync(extracted.command, args, { cwd: repo, input, encoding: "utf8", env });
  }
  return spawnSync(extracted.command, {
    cwd: repo,
    input,
    encoding: "utf8",
    env,
    shell: true,
  });
}
