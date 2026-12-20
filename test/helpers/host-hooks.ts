import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export type HookTarget = "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini";
export type HookTestShell =
  "system" | "sh" | "bash" | "zsh" | "cmd" | "powershell" | "pwsh" | "gitbash";

export interface ExtractedHookCommand {
  command: string;
  args?: string[];
  windowsCommand?: string;
  powershell?: string;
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

function isFactoryRuntimeRef(text: string): boolean {
  return text.includes(".factory/runtime/hooks/host-hook.js") || text.includes(".factory/hook.mjs");
}

function findFactoryNestedCommand(entries: unknown): ExtractedHookCommand {
  if (!Array.isArray(entries)) throw new Error("nested hook entries are missing");
  for (const group of entries) {
    if (!isRecord(group) || !Array.isArray(group.hooks)) continue;
    for (const hook of group.hooks) {
      if (!isRecord(hook)) continue;
      if (
        typeof hook.command === "string" &&
        isFactoryRuntimeRef(hook.command) &&
        hook.command.includes(" guard")
      ) {
        return {
          command: hook.command,
          ...(typeof hook.commandWindows === "string"
            ? { windowsCommand: hook.commandWindows }
            : {}),
        };
      }
      if (
        hook.command === "node" &&
        Array.isArray(hook.args) &&
        hook.args.some((arg) => isFactoryRuntimeRef(String(arg))) &&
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
    if (isFactoryRuntimeRef(entry.command)) {
      return {
        command: entry.command,
        ...(typeof entry.powershell === "string" ? { powershell: entry.powershell } : {}),
      };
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
  return value.replaceAll("${CLAUDE_PROJECT_DIR}", repo);
}

function shellExecutable(shell: HookTestShell): string {
  switch (shell) {
    case "cmd":
      return "cmd.exe";
    case "powershell":
      return "powershell.exe";
    case "pwsh":
      return "pwsh";
    case "gitbash":
      return process.platform === "win32" ? "bash.exe" : "bash";
    default:
      return shell;
  }
}

function shellInvocation(
  shell: HookTestShell,
  command: string,
): { command: string; args: string[] } {
  if (shell === "cmd") return { command: "cmd.exe", args: ["/d", "/s", "/c", command] };
  if (shell === "powershell" || shell === "pwsh") {
    return {
      command: shellExecutable(shell),
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `${command}; if ($null -eq $LASTEXITCODE) { exit 1 } else { exit $LASTEXITCODE }`,
      ],
    };
  }
  return { command: shellExecutable(shell), args: ["-c", command] };
}

export function shellIsAvailable(shell: HookTestShell): boolean {
  if (shell === "system") return true;
  if ((shell === "cmd" || shell === "powershell") && process.platform !== "win32") return false;
  if (shell === "gitbash" && process.platform !== "win32") return shellIsAvailable("bash");
  const executable = shellExecutable(shell);
  const probe =
    shell === "cmd"
      ? spawnSync(executable, ["/d", "/s", "/c", "exit 0"], { stdio: "ignore" })
      : shell === "powershell" || shell === "pwsh"
        ? spawnSync(executable, ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore" })
        : spawnSync(executable, ["-c", "exit 0"], { stdio: "ignore" });
  return probe.status === 0;
}

function defaultShellForTarget(target: HookTarget): HookTestShell {
  if (process.platform === "win32") return target === "codex" ? "powershell" : "cmd";
  return "sh";
}

function commandForShell(
  extracted: ExtractedHookCommand,
  target: HookTarget,
  shell: HookTestShell,
): string {
  if (
    target === "codex" &&
    (shell === "powershell" || shell === "pwsh") &&
    extracted.windowsCommand
  ) {
    return extracted.windowsCommand;
  }
  if (
    target === "windsurf" &&
    (shell === "powershell" || shell === "pwsh") &&
    extracted.powershell
  ) {
    return extracted.powershell;
  }
  return extracted.command;
}

export function executeGeneratedGuard(
  repo: string,
  target: HookTarget,
  command: string,
  options: { shell?: HookTestShell } = {},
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
  const shell = options.shell ?? defaultShellForTarget(target);
  const commandText = commandForShell(extracted, target, shell);
  if (shell === "system") {
    return spawnSync(commandText, {
      cwd: repo,
      input,
      encoding: "utf8",
      env,
      shell: true,
    });
  }
  const invocation = shellInvocation(shell, commandText);
  return spawnSync(invocation.command, invocation.args, {
    cwd: repo,
    input,
    encoding: "utf8",
    env,
  });
}
