/**
 * Per-host hook wire-format capabilities.
 *
 * Everything the hook runtime and doctor probes need to know about a host's
 * payload shape, environment, and output encoding lives here in the adapters
 * layer, so src/hooks/ and src/cli/ stay host-agnostic dispatchers. Adding a
 * host requires a complete codec entry; Record exhaustiveness enforces it.
 */
export type HookHost = "devin" | "claude" | "codex" | "cursor" | "windsurf" | "gemini";

export interface HookPayload {
  cwd?: unknown;
  command?: unknown;
  tool_input?: {
    command?: unknown;
    workdir?: unknown;
    cwd?: unknown;
  };
  tool_info?: {
    command_line?: unknown;
    cwd?: unknown;
  };
  workspace_roots?: unknown;
}

export interface GuardDenyEncoding {
  json?: unknown;
  stderrText?: string;
  exitCode: number;
}

export interface HostHookCodec {
  host: HookHost;
  projectEnvVar?: string;
  extractCommand(payload: HookPayload): string | undefined;
  encodeGuardDeny(reason: string): GuardDenyEncoding;
  encodeSessionContext(additionalContext: string): unknown;
  probePayload(cwd: string): Record<string, unknown>;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function toolInputCommand(payload: HookPayload): string | undefined {
  return stringField(payload.tool_input?.command);
}

function claudeDeny(reason: string): GuardDenyEncoding {
  return {
    json: {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    },
    exitCode: 0,
  };
}

function genericProbe(cwd: string): Record<string, unknown> {
  return { cwd, tool_input: { command: "git status --short", workdir: cwd } };
}

function sessionContextJson(additionalContext: string): unknown {
  return {
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext,
    },
  };
}

export const HOST_HOOK_CODECS: Record<HookHost, HostHookCodec> = {
  devin: {
    host: "devin",
    projectEnvVar: "DEVIN_PROJECT_DIR",
    extractCommand: toolInputCommand,
    encodeGuardDeny: (reason) => ({ json: { decision: "block", reason }, exitCode: 2 }),
    encodeSessionContext: sessionContextJson,
    probePayload: genericProbe,
  },
  claude: {
    host: "claude",
    projectEnvVar: "CLAUDE_PROJECT_DIR",
    extractCommand: toolInputCommand,
    encodeGuardDeny: claudeDeny,
    encodeSessionContext: sessionContextJson,
    probePayload: genericProbe,
  },
  codex: {
    host: "codex",
    extractCommand: toolInputCommand,
    encodeGuardDeny: claudeDeny,
    encodeSessionContext: sessionContextJson,
    probePayload: genericProbe,
  },
  cursor: {
    host: "cursor",
    projectEnvVar: "CURSOR_PROJECT_DIR",
    extractCommand: (payload) => stringField(payload.command),
    encodeGuardDeny: (reason) => ({
      json: { permission: "deny", user_message: reason, agent_message: reason },
      exitCode: 0,
    }),
    encodeSessionContext: sessionContextJson,
    probePayload: (cwd) => ({ command: "git status --short", cwd }),
  },
  windsurf: {
    host: "windsurf",
    extractCommand: (payload) => stringField(payload.tool_info?.command_line),
    encodeGuardDeny: (reason) => ({ stderrText: reason, exitCode: 2 }),
    encodeSessionContext: sessionContextJson,
    probePayload: (cwd) => ({ tool_info: { command_line: "git status --short", cwd } }),
  },
  gemini: {
    host: "gemini",
    projectEnvVar: "GEMINI_PROJECT_DIR",
    extractCommand: toolInputCommand,
    encodeGuardDeny: (reason) => ({ json: { decision: "deny", reason }, exitCode: 0 }),
    encodeSessionContext: (additionalContext) => ({
      additionalContext,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
    }),
    probePayload: genericProbe,
  },
};

export function isHookHost(value: unknown): value is HookHost {
  return typeof value === "string" && Object.hasOwn(HOST_HOOK_CODECS, value);
}
