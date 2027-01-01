import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_ADAPTERS } from "../agents/adapters.js";
import {
  HOST_HOOK_CODECS,
  isHookHost,
  verifyExtendedHookDenyOutput,
  verifyGuardDenyOutput,
  type ExtendedHookKind,
} from "../agents/hook-codecs.js";
import {
  loadConfig,
  RUNTIME_CONFIG_COMPATIBILITY_MARKER_PREFIX,
  type FactoryConfig,
} from "../core/config.js";
import { formatPrimaryCheckoutCommandGuidance, inferCliPrefix } from "../core/cli-invocation.js";
import { getPrimaryCheckoutRoot, runCommand, sanitizeGitEnvironment } from "../core/git.js";

export function hookEntrypoint(cwd: string, installMode: "linked" | "vendored"): string {
  return installMode === "linked"
    ? path.join(cwd, ".factory", "hook.mjs")
    : path.join(cwd, ".factory", "runtime", "hooks", "host-hook.js");
}

export function expectedHookMarker(installMode: "linked" | "vendored"): string {
  return installMode === "linked" ? ".factory/hook.mjs" : ".factory/runtime/hooks/host-hook.js";
}

function missingRuntimeDetail(installMode: "linked" | "vendored", cliPrefix: string): string {
  return installMode === "linked"
    ? `generated .factory/hook.mjs shim is missing; run ${cliPrefix} sync`
    : "generated host-hook runtime is missing";
}

function guardProbePayload(target: string, cwd: string, command?: string): Record<string, unknown> {
  return isHookHost(target) ? HOST_HOOK_CODECS[target].probePayload(cwd, command) : { cwd };
}

function isRuntimeConfigSkewProbeOutput(
  cwd: string,
  output: string,
  installMode: "linked" | "vendored",
): boolean {
  if (installMode !== "vendored") return false;
  if (
    !output.includes(RUNTIME_CONFIG_COMPATIBILITY_MARKER_PREFIX) &&
    !output.includes("vendored runtime/config compatibility skew")
  ) {
    return false;
  }
  try {
    loadConfig(getPrimaryCheckoutRoot(cwd));
    return true;
  } catch {
    return false;
  }
}

function runtimeConfigSkewDetail(cwd: string, prefix: string): string {
  let primaryRoot: string;
  try {
    primaryRoot = getPrimaryCheckoutRoot(cwd);
  } catch {
    primaryRoot = cwd;
  }
  const cliPrefix = inferCliPrefix(primaryRoot);
  const recoveryGuidance = formatPrimaryCheckoutCommandGuidance(primaryRoot, cliPrefix, [
    ["--cwd", cwd, "sync"],
    ["--cwd", cwd, "doctor"],
  ]);
  return `${prefix}: likely vendored runtime/config compatibility skew; the hook runtime rejected configuration that the current factory CLI parses. Ask the human operator to ${recoveryGuidance}. Do not hand-edit .factory/runtime, disable hooks, or start a merge merely to inspect.`;
}

export function probeHostGuard(
  cwd: string,
  target: string,
  installMode: "linked" | "vendored" = "vendored",
): { ok: boolean; detail: string } {
  const runtime = hookEntrypoint(cwd, installMode);
  if (!existsSync(runtime)) {
    return { ok: false, detail: missingRuntimeDetail(installMode, inferCliPrefix(cwd)) };
  }
  const probe = runCommand(process.execPath, [runtime, target, "guard"], cwd, {
    allowFailure: true,
    input: JSON.stringify(guardProbePayload(target, cwd)),
    timeoutMs: 5_000,
  });
  const probeOutput = (probe.stdout || probe.stderr).trim();
  if (probeOutput && isRuntimeConfigSkewProbeOutput(cwd, probeOutput, installMode)) {
    const prefix = probe.ok
      ? `guard probe unexpectedly emitted output: ${probeOutput}`
      : `guard probe exited ${probe.status ?? "without a status"}: ${probeOutput}`;
    return { ok: false, detail: runtimeConfigSkewDetail(cwd, prefix) };
  }
  if (!probe.ok) {
    return {
      ok: false,
      detail: `guard probe exited ${probe.status ?? "without a status"}: ${probeOutput || "no output"}`,
    };
  }
  if (probeOutput) {
    return {
      ok: false,
      detail: `guard probe unexpectedly emitted output: ${probeOutput}`,
    };
  }
  if (!isHookHost(target)) {
    return { ok: false, detail: `unsupported hook target for guard probe: ${target}` };
  }
  const denyProbe = runCommand(process.execPath, [runtime, target, "guard"], cwd, {
    allowFailure: true,
    input: JSON.stringify(guardProbePayload(target, cwd, "gh pr merge 0")),
    timeoutMs: 5_000,
  });
  const denied = verifyGuardDenyOutput(
    target,
    denyProbe.status,
    denyProbe.stdout,
    denyProbe.stderr,
  );
  if (!denied.ok) return { ok: false, detail: denied.detail };
  return {
    ok: true,
    detail: "guard runtime accepted a benign command and blocked a protected command",
  };
}

export function probeHostSession(
  cwd: string,
  target: string,
  installMode: "linked" | "vendored" = "vendored",
): { ok: boolean; detail: string } {
  const runtime = hookEntrypoint(cwd, installMode);
  if (!existsSync(runtime)) {
    return { ok: false, detail: missingRuntimeDetail(installMode, inferCliPrefix(cwd)) };
  }
  const probe = runCommand(process.execPath, [runtime, target, "session-start"], cwd, {
    allowFailure: true,
    input: JSON.stringify(guardProbePayload(target, cwd)),
    timeoutMs: 5_000,
  });
  if (!probe.ok) {
    return {
      ok: false,
      detail: `session-context probe exited ${probe.status ?? "without a status"}: ${(probe.stderr || probe.stdout).trim() || "no output"}`,
    };
  }
  try {
    const parsed = JSON.parse(probe.stdout.trim()) as {
      additionalContext?: unknown;
      hookSpecificOutput?: { additionalContext?: unknown };
    };
    const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
    if (typeof context === "string" && context.includes("Checkout:")) {
      return { ok: true, detail: "session-context runtime emitted the expected context shape" };
    }
    if (
      typeof context === "string" &&
      (context.includes(RUNTIME_CONFIG_COMPATIBILITY_MARKER_PREFIX) ||
        context.includes("vendored runtime/config compatibility skew"))
    ) {
      return { ok: false, detail: context };
    }
    return {
      ok: false,
      detail: "session-context probe output did not contain the expected additionalContext shape",
    };
  } catch {
    return { ok: false, detail: "session-context probe output was not valid JSON" };
  }
}

export function probeExtendedHook(
  cwd: string,
  target: string,
  kind: ExtendedHookKind,
  installMode: "linked" | "vendored" = "vendored",
): { ok: boolean; detail: string } {
  const runtime = hookEntrypoint(cwd, installMode);
  if (!existsSync(runtime)) {
    return { ok: false, detail: missingRuntimeDetail(installMode, inferCliPrefix(cwd)) };
  }
  const env: NodeJS.ProcessEnv = {
    ...sanitizeGitEnvironment(process.env),
    SFACTORY_HOOK_PROBE: "1",
  };
  delete env.SFACTORY_READ_ONLY;
  const allowPayload =
    kind === "post-tool"
      ? { cwd, tool_name: "Read", tool_input: { file_path: path.join(cwd, "README.md") } }
      : { cwd };
  const probe = runCommand(process.execPath, [runtime, target, kind], cwd, {
    allowFailure: true,
    input: JSON.stringify(allowPayload),
    timeoutMs: 5_000,
    env,
  });
  const probeOutput = (probe.stdout || probe.stderr).trim();
  if (!probe.ok || probeOutput) {
    return {
      ok: false,
      detail: `${kind} allow probe ${probe.ok ? `unexpectedly emitted output: ${probeOutput}` : `exited ${probe.status ?? "without a status"}: ${probeOutput || "no output"}`}`,
    };
  }
  const deny = runCommand(process.execPath, [runtime, target, kind], cwd, {
    allowFailure: true,
    input: "{",
    timeoutMs: 5_000,
    env,
  });
  const denied = verifyExtendedHookDenyOutput(deny.status, deny.stdout, deny.stderr);
  if (!denied.ok) return { ok: false, detail: `${kind} ${denied.detail}` };
  return {
    ok: true,
    detail: `${kind} runtime allowed a benign payload and failed closed on malformed input`,
  };
}

export interface ConfiguredHookProbe {
  target: string;
  kind: "installed" | "guard" | "session" | ExtendedHookKind;
  ok: boolean;
  detail: string;
  required: boolean;
}

/**
 * Verifies installed host hooks end to end for every configured hook-capable
 * target: the host hook file references the correct mode entrypoint and the
 * guard runtime accepts a benign command. Shared by `sfactory doctor` and the
 * post-`sfactory sync` verification pass.
 */
export function probeConfiguredHooks(cwd: string, config: FactoryConfig): ConfiguredHookProbe[] {
  const results: ConfiguredHookProbe[] = [];
  if (!config.agents.hooks) return results;
  const installMode = config.installMode ?? "vendored";
  const marker = expectedHookMarker(installMode);
  const hookTargets = config.agents.targets.filter(
    (target) => AGENT_ADAPTERS[target].supportsHooks,
  );
  for (const target of hookTargets) {
    const adapter = AGENT_ADAPTERS[target];
    const hookPath = adapter.hookPath ?? "";
    const absolute = path.join(cwd, hookPath);
    const installed = existsSync(absolute) && readFileSync(absolute, "utf8").includes(marker);
    results.push({ target, kind: "installed", ok: installed, detail: hookPath, required: true });
    if (!installed) continue;
    const guard = probeHostGuard(cwd, target, installMode);
    results.push({ target, kind: "guard", ok: guard.ok, detail: guard.detail, required: true });
    if (adapter.supportsSessionContext) {
      const session = probeHostSession(cwd, target, installMode);
      results.push({
        target,
        kind: "session",
        ok: session.ok,
        detail: session.detail,
        required: false,
      });
    }
    if (config.security.extendedHooks && adapter.supportsExtendedHooks) {
      for (const kind of ["post-tool", "subagent-stop"] as const) {
        const extended = probeExtendedHook(cwd, target, kind, installMode);
        results.push({ target, kind, ok: extended.ok, detail: extended.detail, required: true });
      }
    }
  }
  return results;
}
