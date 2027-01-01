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
  tool_name?: unknown;
  session_id?: unknown;
  agent_id?: unknown;
  tool_input?: {
    command?: unknown;
    workdir?: unknown;
    cwd?: unknown;
    file_path?: unknown;
    path?: unknown;
    notebook_path?: unknown;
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
  /**
   * Present only for hosts with a verified PostToolUse/SubagentStop contract;
   * must stay consistent with `AGENT_ADAPTERS[host].supportsExtendedHooks`.
   */
  encodeExtendedHookDeny?: (reason: string) => GuardDenyEncoding;
  probePayload(cwd: string, command?: string): Record<string, unknown>;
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

function extendedHookDeny(reason: string): GuardDenyEncoding {
  return { json: { decision: "block", reason }, stderrText: reason, exitCode: 2 };
}

function genericProbe(cwd: string, command = "git status --short"): Record<string, unknown> {
  return { cwd, tool_input: { command, workdir: cwd } };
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
    encodeExtendedHookDeny: extendedHookDeny,
    projectEnvVar: "DEVIN_PROJECT_DIR",
    extractCommand: toolInputCommand,
    encodeGuardDeny: (reason) => ({ json: { decision: "block", reason }, exitCode: 2 }),
    encodeSessionContext: sessionContextJson,
    probePayload: genericProbe,
  },
  claude: {
    host: "claude",
    encodeExtendedHookDeny: extendedHookDeny,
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
    probePayload: (cwd, command = "git status --short") => ({ command, cwd }),
  },
  windsurf: {
    host: "windsurf",
    extractCommand: (payload) => stringField(payload.tool_info?.command_line),
    encodeGuardDeny: (reason) => ({ stderrText: reason, exitCode: 2 }),
    encodeSessionContext: sessionContextJson,
    probePayload: (cwd, command = "git status --short") => ({
      tool_info: { command_line: command, cwd },
    }),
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

function parseJsonOutput(stdout: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Verifies the host-specific deny wire contract for a guard probe. This is a
 * negative-path check: a broken shim that allows everything must not pass
 * doctor merely because it accepts benign commands silently.
 */
export function verifyGuardDenyOutput(
  host: HookHost,
  status: number | null,
  stdout: string,
  stderr: string,
): { ok: boolean; detail: string } {
  const parsed = parseJsonOutput(stdout);
  const fail = (expected: string) => ({
    ok: false,
    detail: `guard deny probe did not produce the expected ${host} deny encoding (${expected}); status=${status ?? "none"}, stdout=${stdout.trim() || "empty"}, stderr=${stderr.trim() || "empty"}`,
  });
  if (host === "devin") {
    return status === 2 && parsed?.decision === "block"
      ? { ok: true, detail: "guard runtime blocked a protected command" }
      : fail('exit 2 with stdout decision="block"');
  }
  if (host === "windsurf") {
    return status === 2 && stderr.trim().length > 0
      ? { ok: true, detail: "guard runtime blocked a protected command" }
      : fail("exit 2 with a stderr reason");
  }
  if (host === "claude" || host === "codex") {
    const hookOutput = parsed?.hookSpecificOutput;
    const permissionDecision =
      typeof hookOutput === "object" && hookOutput !== null
        ? (hookOutput as Record<string, unknown>).permissionDecision
        : undefined;
    return status === 0 && permissionDecision === "deny"
      ? { ok: true, detail: "guard runtime blocked a protected command" }
      : fail('exit 0 with hookSpecificOutput.permissionDecision="deny"');
  }
  if (host === "cursor") {
    return status === 0 && parsed?.permission === "deny"
      ? { ok: true, detail: "guard runtime blocked a protected command" }
      : fail('exit 0 with stdout permission="deny"');
  }
  return status === 0 && parsed?.decision === "deny"
    ? { ok: true, detail: "guard runtime blocked a protected command" }
    : fail('exit 0 with stdout decision="deny"');
}

export type ExtendedHookKind = "post-tool" | "subagent-stop";

/**
 * Verifies the fail-closed wire contract for extended (PostToolUse /
 * SubagentStop) hook denials: exit 2, a blocking JSON decision, and a stderr
 * reason.
 */
export function verifyExtendedHookDenyOutput(
  status: number | null,
  stdout: string,
  stderr: string,
): { ok: boolean; detail: string } {
  const parsed = parseJsonOutput(stdout);
  return status === 2 && parsed?.decision === "block" && stderr.trim().length > 0
    ? { ok: true, detail: "blocked a fail-closed probe" }
    : {
        ok: false,
        detail: `deny probe did not produce the expected block encoding (exit 2, stdout decision="block", stderr reason); status=${status ?? "none"}, stdout=${stdout.trim() || "empty"}, stderr=${stderr.trim() || "empty"}`,
      };
}

export function isHookHost(value: unknown): value is HookHost {
  return typeof value === "string" && Object.hasOwn(HOST_HOOK_CODECS, value);
}
