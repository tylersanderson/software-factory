#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { evaluateExecCommand } from "../core/guard.js";
import {
  appendAuditEntry,
  describeAuditAppendFailure,
  verifyAuditChain,
  type AuditOutcome,
} from "../core/audit.js";
import {
  classifyConfigRuntimeCompatibility,
  configPathFor,
  loadBaseConfig,
  loadConfig,
  runtimeConfigCompatibilityMarker,
  type ConfigRuntimeCompatibilityClassification,
} from "../core/config.js";
import {
  getCurrentBranch,
  getGitCommonDir,
  getPrimaryCheckoutRoot,
  getRepositoryRoot,
  isLinkedWorktree,
} from "../core/git.js";
import { factoryErrorCode } from "../core/errors.js";
import { isDirectExecution } from "./entrypoint.js";
import { writeFully } from "./stream-output.js";
import { normalizeHostPathInput } from "../core/platform-path.js";
import { isFactoryPrWorktreePath } from "../core/worktree-paths.js";
import { formatPrimaryCheckoutCommandGuidance, inferCliPrefix } from "../core/cli-invocation.js";
import { buildSessionStartContext } from "./session-start.js";
import {
  HOST_HOOK_CODECS,
  isHookHost,
  type ExtendedHookKind,
  type HookHost,
  type HookPayload,
} from "../agents/hook-codecs.js";

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      raw += chunk;
    });
    process.stdin.on("end", () => {
      resolve(raw);
    });
  });
}

function writeJson(value: unknown): Promise<void> {
  return writeFully(process.stdout, `${JSON.stringify(value)}\n`);
}

function payloadCwd(payload: HookPayload): string | undefined {
  if (typeof payload.cwd === "string" && payload.cwd) return payload.cwd;
  if (typeof payload.tool_input?.cwd === "string" && payload.tool_input.cwd) {
    return payload.tool_input.cwd;
  }
  if (typeof payload.tool_input?.workdir === "string" && payload.tool_input.workdir) {
    return payload.tool_input.workdir;
  }
  if (typeof payload.tool_info?.cwd === "string" && payload.tool_info.cwd) {
    return payload.tool_info.cwd;
  }
  if (Array.isArray(payload.workspace_roots) && typeof payload.workspace_roots[0] === "string") {
    return payload.workspace_roots[0];
  }
  return undefined;
}

function invocationDirectory(host: HookHost, payload: HookPayload): string {
  const envVar = HOST_HOOK_CODECS[host].projectEnvVar;
  const envValue = envVar ? process.env[envVar] : undefined;
  return path.resolve(normalizeHostPathInput(payloadCwd(payload) ?? envValue ?? process.cwd()));
}

function realpathIfPossible(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}

function comparablePath(target: string): string {
  let resolved = path.resolve(target);
  if (existsSync(resolved)) resolved = realpathIfPossible(resolved);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function runtimeDirForEntrypoint(filePath: string): string {
  return path.dirname(path.dirname(filePath));
}

function isVendoredRuntimeEntrypoint(filePath: string): boolean {
  if (path.basename(filePath) !== "host-hook.js") return false;
  const hooksDir = path.dirname(filePath);
  if (path.basename(hooksDir) !== "hooks") return false;
  const runtimeDir = path.dirname(hooksDir);
  if (path.basename(runtimeDir) !== "runtime") return false;
  return path.basename(path.dirname(runtimeDir)) === ".factory";
}

function readRuntimePackageVersion(runtimeDir: string): string | undefined {
  try {
    const parsed = JSON.parse(
      readFileSync(path.join(runtimeDir, "package.json"), "utf8"),
    ) as unknown;
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" && version ? version : undefined;
  } catch {
    return undefined;
  }
}

function runtimePackageVersionsDiffer(
  currentEntrypoint: string,
  primaryEntrypoint: string,
): boolean {
  const currentVersion = readRuntimePackageVersion(runtimeDirForEntrypoint(currentEntrypoint));
  const primaryVersion = readRuntimePackageVersion(runtimeDirForEntrypoint(primaryEntrypoint));
  return (
    currentVersion !== undefined &&
    primaryVersion !== undefined &&
    currentVersion !== primaryVersion
  );
}

function sharesRepositoryWithEntrypoint(currentEntrypoint: string, workdir: string): boolean {
  try {
    const runtimeRoot = getRepositoryRoot(runtimeDirForEntrypoint(currentEntrypoint));
    const targetRoot = getRepositoryRoot(workdir);
    if (!runtimeRoot || !targetRoot) return false;
    return (
      comparablePath(getGitCommonDir(runtimeRoot)) === comparablePath(getGitCommonDir(targetRoot))
    );
  } catch {
    return false;
  }
}

function readJsonFile(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
}

interface RuntimeConfigCompatibilityAssessment {
  baseConfigValid: boolean;
  classification: ConfigRuntimeCompatibilityClassification | undefined;
}

function assessRuntimeConfigCompatibility(
  primaryRoot: string,
): RuntimeConfigCompatibilityAssessment {
  try {
    loadBaseConfig(primaryRoot);
    return { baseConfigValid: true, classification: undefined };
  } catch (baseError) {
    try {
      const classification = classifyConfigRuntimeCompatibility(
        baseError,
        readJsonFile(configPathFor(primaryRoot)),
      );
      return {
        baseConfigValid: false,
        classification: classification.isCompatibility ? classification : undefined,
      };
    } catch {
      return { baseConfigValid: false, classification: undefined };
    }
  }
}

function isLikelyRuntimeConfigSkew(primaryRoot: string): boolean {
  return assessRuntimeConfigCompatibility(primaryRoot).classification !== undefined;
}

function configLoadFailureGuidance(error: unknown, primaryRoot: string, workdir: string): string {
  const detail = error instanceof Error ? error.message : String(error);
  const assessment = assessRuntimeConfigCompatibility(primaryRoot);
  const compatibility = assessment.classification;
  if (!compatibility) {
    const repairTarget = assessment.baseConfigValid
      ? ".factory/config.local.json"
      : ".factory/config.json";
    return `${detail}. Repair ${repairTarget} or run ${inferCliPrefix(primaryRoot)} doctor before executing shell commands.`;
  }
  const targetRoot = getRepositoryRoot(workdir) ?? workdir;
  const recoveryGuidance = formatPrimaryCheckoutCommandGuidance(
    primaryRoot,
    inferCliPrefix(primaryRoot),
    [
      ["--cwd", targetRoot, "sync"],
      ["--cwd", targetRoot, "doctor"],
    ],
  );
  const marker = runtimeConfigCompatibilityMarker(compatibility);
  const unsupported = compatibility.unsupportedFeatures;
  const cause =
    unsupported.length > 0
      ? `the configuration declares hook runtime compatibility feature(s) this vendored runtime does not support [CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED]: ${unsupported.join(", ")}`
      : "the hook runtime cannot parse a newer valid projectDocs form";
  return `${detail}. This is likely vendored runtime/config compatibility skew (${marker}): ${cause}. Ask the human operator to ${recoveryGuidance}. The sync command uses factory-managed file synchronization only; do not hand-edit .factory/runtime, disable hooks, or start a merge merely to inspect.`;
}

interface HostHookRuntimeModule {
  runHostGuard: (host: HookHost, payload: HookPayload) => Promise<number>;
  runHostSessionStart: (host: HookHost, payload: HookPayload) => Promise<number>;
  runHostPostTool?: (host: HookHost, payload: HookPayload) => Promise<number>;
  runHostSubagentStop?: (host: HookHost, payload: HookPayload) => Promise<number>;
}

function isHostHookRuntimeModule(value: unknown): value is HostHookRuntimeModule {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<HostHookRuntimeModule>;
  return (
    typeof candidate.runHostGuard === "function" &&
    typeof candidate.runHostSessionStart === "function"
  );
}

type PrimaryRuntimeInvocation =
  | { state: "not-applicable" }
  | { state: "failed"; reason: string }
  | { state: "handled"; code: number };

function trustedPrimarySyncGuidance(primaryRoot: string): string {
  return formatPrimaryCheckoutCommandGuidance(primaryRoot, inferCliPrefix(primaryRoot), [["sync"]]);
}

async function invokePrimaryRuntime(
  host: HookHost,
  kind: "guard" | "session-start" | ExtendedHookKind,
  payload: HookPayload,
  workdir: string,
  force = false,
): Promise<PrimaryRuntimeInvocation> {
  const currentEntrypoint = fileURLToPath(import.meta.url);
  if (!isVendoredRuntimeEntrypoint(currentEntrypoint)) return { state: "not-applicable" };
  let primaryRoot: string;
  try {
    primaryRoot = getPrimaryCheckoutRoot(workdir);
  } catch {
    return { state: "not-applicable" };
  }
  if (!sharesRepositoryWithEntrypoint(currentEntrypoint, workdir)) {
    return { state: "not-applicable" };
  }
  const primaryEntrypoint = path.join(primaryRoot, ".factory", "runtime", "hooks", "host-hook.js");
  if (comparablePath(currentEntrypoint) === comparablePath(primaryEntrypoint)) {
    return { state: "not-applicable" };
  }
  if (!force && !runtimePackageVersionsDiffer(currentEntrypoint, primaryEntrypoint)) {
    return { state: "not-applicable" };
  }
  if (!existsSync(primaryEntrypoint)) {
    return {
      state: "failed",
      reason: `trusted primary vendored hook runtime is missing at ${primaryEntrypoint}. Ask the human operator to ${trustedPrimarySyncGuidance(primaryRoot)}, then retry.`,
    };
  }
  let runtime: unknown;
  try {
    runtime = await import(pathToFileURL(primaryEntrypoint).href);
  } catch (error) {
    return {
      state: "failed",
      reason: `unable to load trusted primary vendored hook runtime at ${primaryEntrypoint}: ${error instanceof Error ? error.message : String(error)}. Ask the human operator to ${trustedPrimarySyncGuidance(primaryRoot)}, then retry.`,
    };
  }
  if (!isHostHookRuntimeModule(runtime)) {
    return {
      state: "failed",
      reason: `trusted primary vendored hook runtime at ${primaryEntrypoint} does not expose the expected hook interface. Ask the human operator to ${trustedPrimarySyncGuidance(primaryRoot)}, then retry.`,
    };
  }
  try {
    const handler =
      kind === "guard"
        ? runtime.runHostGuard
        : kind === "session-start"
          ? runtime.runHostSessionStart
          : kind === "post-tool"
            ? runtime.runHostPostTool
            : runtime.runHostSubagentStop;
    if (typeof handler !== "function") {
      return {
        state: "failed",
        reason: `trusted primary vendored hook runtime at ${primaryEntrypoint} does not support ${kind} hooks. Ask the human operator to ${trustedPrimarySyncGuidance(primaryRoot)}, then retry.`,
      };
    }
    return { state: "handled", code: await handler(host, payload) };
  } catch (error) {
    return {
      state: "failed",
      reason: `trusted primary vendored hook runtime at ${primaryEntrypoint} failed during ${kind} evaluation: ${error instanceof Error ? error.message : String(error)}. Ask the human operator to ${trustedPrimarySyncGuidance(primaryRoot)}, then retry.`,
    };
  }
}

// Denied commands are recorded as guard.pretool audit evidence using a digest
// of the command only; the raw shell text is never written to the audit log.
// Recording is best-effort — the deny response must still reach the host even
// when the append fails. Allowed commands run no audit I/O at all.
function recordGuardDenialAudit(primaryRoot: string, command: string): string {
  try {
    if (!existsSync(path.join(primaryRoot, ".factory"))) return "";
    appendAuditEntry(primaryRoot, {
      runId: randomUUID(),
      step: "guard.pretool",
      stepType: "guard",
      attempt: "first-pass",
      outcome: "fail_workflow",
      intentionalFailure: false,
      exitCode: null,
      inputHash: createHash("sha256").update(command, "utf8").digest("hex"),
      detailCode: "GUARD_DENIED",
    });
    return "";
  } catch (error) {
    // Deny emission must not depend on audit evidence being writable; the
    // failure is appended to the deny reason so operators can see it.
    return ` (warning: audit evidence for this denial was not recorded: ${describeAuditAppendFailure(error)})`;
  }
}

async function emitGuardDeny(host: HookHost, reason: string): Promise<number> {
  const encoded = HOST_HOOK_CODECS[host].encodeGuardDeny(reason);
  if (encoded.json !== undefined) await writeJson(encoded.json);
  if (encoded.stderrText !== undefined) await writeFully(process.stderr, `${encoded.stderrText}\n`);
  return encoded.exitCode;
}

function emitGuardUnavailable(host: HookHost, reason: string): Promise<number> {
  // A missing/malformed payload or an internal evaluation error means the guard
  // cannot establish that the command is safe. Fail closed rather than letting
  // an adapter or runtime incompatibility silently remove the mechanical guard.
  return emitGuardDeny(host, `sfactory guard unavailable: ${reason}`);
}

interface PrimaryConfigLoadFailure {
  error: unknown;
  primaryRoot: string;
  configPath: string;
}

function primaryConfigLoadFailure(workdir: string): PrimaryConfigLoadFailure | undefined {
  try {
    const primaryRoot = getPrimaryCheckoutRoot(workdir);
    const configPath = configPathFor(primaryRoot);
    if (!existsSync(configPath)) return undefined;
    try {
      loadConfig(primaryRoot);
      return undefined;
    } catch (error) {
      return { error, primaryRoot, configPath };
    }
  } catch {
    return undefined;
  }
}

function delegatedFailureSuffix(delegated: PrimaryRuntimeInvocation): string {
  return delegated.state === "failed"
    ? ` Trusted primary runtime routing was unavailable: ${delegated.reason}`
    : "";
}

async function emitSessionWarning(host: HookHost, warning: string): Promise<number> {
  const encoded = HOST_HOOK_CODECS[host].encodeSessionContext(warning);
  if (encoded !== undefined) await writeJson(encoded);
  return 0;
}

export async function runHostGuard(host: HookHost, payload: HookPayload): Promise<number> {
  const codec = HOST_HOOK_CODECS[host];
  const command = codec.extractCommand(payload);
  if (!command) {
    return emitGuardUnavailable(host, `${host} hook payload did not contain a shell command`);
  }
  const workdir = invocationDirectory(host, payload);
  let config;
  let primaryRoot: string;
  try {
    primaryRoot = getPrimaryCheckoutRoot(workdir);
    try {
      config = loadConfig(primaryRoot);
    } catch (error) {
      const configPath = configPathFor(primaryRoot);
      if (existsSync(configPath)) {
        const delegated = await invokePrimaryRuntime(host, "guard", payload, workdir, true);
        if (delegated.state === "handled") return delegated.code;
        const routingSuffix = delegatedFailureSuffix(delegated);
        return await emitGuardUnavailable(
          host,
          `${configLoadFailureGuidance(error, primaryRoot, workdir)}${routingSuffix}`,
        );
      }
      config = undefined;
    }
  } catch (error) {
    return emitGuardUnavailable(
      host,
      `unable to resolve the trusted primary checkout: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    const result = evaluateExecCommand(command, {
      workdir,
      ...(config ? { config } : {}),
      resolveBranch: (dir) => getCurrentBranch(dir),
      resolveIsLinkedWorktree: (dir) => isLinkedWorktree(dir),
      ...(config
        ? {
            resolveIsFactoryPrWorktree: (dir: string) =>
              isFactoryPrWorktreePath(dir, primaryRoot, config),
          }
        : {}),
    });
    if (!result.allowed) {
      const auditWarning = recordGuardDenialAudit(primaryRoot, command);
      return await emitGuardDeny(
        host,
        `${result.reason ?? "sfactory guard denied this command"}${auditWarning}`,
      );
    }
  } catch (error) {
    return emitGuardUnavailable(host, error instanceof Error ? error.message : String(error));
  }
  return 0;
}

const PROTECTED_FACTORY_STORE =
  /(?:^|\/)\.factory\/(?:approvals|escalations|issue-ownership|reviews|audit|sentinels)(?:\/|$)/;
const WRITE_TOOL_NAME =
  /^(?:write|edit|multi_?edit|notebook_?edit|apply_?patch|create|str_replace\w*)$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function toolTargetPath(payload: HookPayload): string | undefined {
  const input = payload.tool_input;
  for (const value of [input?.file_path, input?.path, input?.notebook_path]) {
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

function emitExtendedDeny(host: HookHost, reason: string): Promise<number> {
  const encode = HOST_HOOK_CODECS[host].encodeExtendedHookDeny;
  if (!encode) {
    return writeFully(process.stderr, `${reason}\n`).then(() => 2);
  }
  const encoded = encode(reason);
  const writes: Promise<void>[] = [];
  if (encoded.json !== undefined) writes.push(writeJson(encoded.json));
  if (encoded.stderrText !== undefined) {
    writes.push(writeFully(process.stderr, `${encoded.stderrText}\n`));
  }
  return Promise.all(writes).then(() => encoded.exitCode);
}

// Extended-hook audit evidence is hash-only: the digest covers tool/agent
// identifiers and the target path, never file contents, commands, or secrets.
// Returns a failure description so callers can fail closed.
function appendExtendedAudit(
  primaryRoot: string,
  step: string,
  outcome: AuditOutcome,
  hashInput: string,
  detailCode?: string,
): string | undefined {
  if (process.env.SFACTORY_HOOK_PROBE === "1") return undefined;
  if (!existsSync(path.join(primaryRoot, ".factory"))) return undefined;
  try {
    appendAuditEntry(primaryRoot, {
      runId: randomUUID(),
      step,
      stepType: "guard",
      attempt: "first-pass",
      outcome,
      intentionalFailure: false,
      exitCode: null,
      inputHash: sha256Hex(hashInput),
      ...(detailCode ? { detailCode } : {}),
    });
    return undefined;
  } catch (error) {
    return describeAuditAppendFailure(error);
  }
}

async function resolveExtendedContext(
  host: HookHost,
  kind: ExtendedHookKind,
  payload: HookPayload,
): Promise<{ workdir: string; primaryRoot: string } | number> {
  if (!isPlainObject(payload)) {
    return emitExtendedDeny(host, `sfactory ${kind} hook unavailable: malformed hook JSON input`);
  }
  const workdir = invocationDirectory(host, payload);
  try {
    return { workdir, primaryRoot: getPrimaryCheckoutRoot(workdir) };
  } catch (error) {
    return emitExtendedDeny(
      host,
      `sfactory ${kind} hook unavailable: unable to resolve the trusted primary checkout: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function runHostPostTool(host: HookHost, payload: HookPayload): Promise<number> {
  const resolved = await resolveExtendedContext(host, "post-tool", payload);
  if (typeof resolved === "number") return resolved;
  const { workdir, primaryRoot } = resolved;
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const target = toolTargetPath(payload);
  const isWriteTool = WRITE_TOOL_NAME.test(toolName);
  let denial: string | undefined;
  if (isWriteTool && process.env.SFACTORY_READ_ONLY === "1") {
    denial = `write tool ${toolName} is not permitted while SFACTORY_READ_ONLY=1`;
  } else if (target !== undefined) {
    const resolvedTarget = path
      .resolve(workdir, normalizeHostPathInput(target))
      .split(path.sep)
      .join("/");
    if (PROTECTED_FACTORY_STORE.test(resolvedTarget)) {
      denial = "tool targeted a protected .factory/ store that only sfactory commands may write";
    }
  }
  const auditFailure = appendExtendedAudit(
    primaryRoot,
    "guard.posttool",
    denial ? "fail_workflow" : "pass",
    `${toolName}\0${target ?? ""}`,
    denial ? "POSTTOOL_DENIED" : undefined,
  );
  if (denial) {
    return emitExtendedDeny(
      host,
      `sfactory post-tool hook blocked: ${denial}${auditFailure ? ` (warning: audit evidence was not recorded: ${auditFailure})` : ""}`,
    );
  }
  if (auditFailure) {
    return emitExtendedDeny(
      host,
      `sfactory post-tool hook unavailable: audit evidence was not recorded: ${auditFailure}`,
    );
  }
  return 0;
}

export async function runHostSubagentStop(host: HookHost, payload: HookPayload): Promise<number> {
  const resolved = await resolveExtendedContext(host, "subagent-stop", payload);
  if (typeof resolved === "number") return resolved;
  const { primaryRoot } = resolved;
  try {
    verifyAuditChain(primaryRoot);
  } catch (error) {
    const code = factoryErrorCode(error);
    return emitExtendedDeny(
      host,
      `sfactory subagent-stop hook blocked: audit chain verification failed${code ? ` [${code}]` : ""}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const identity = [payload.session_id, payload.agent_id]
    .map((value) => (typeof value === "string" ? value : ""))
    .join("\0");
  const auditFailure = appendExtendedAudit(primaryRoot, "guard.subagent-stop", "pass", identity);
  if (auditFailure) {
    return emitExtendedDeny(
      host,
      `sfactory subagent-stop hook unavailable: audit evidence was not recorded: ${auditFailure}`,
    );
  }
  return 0;
}

export async function runHostSessionStart(host: HookHost, payload: HookPayload): Promise<number> {
  const workdir = invocationDirectory(host, payload);
  const failure = primaryConfigLoadFailure(workdir);
  if (failure) {
    const delegated = await invokePrimaryRuntime(host, "session-start", payload, workdir, true);
    if (delegated.state === "handled") return delegated.code;
    if (isLikelyRuntimeConfigSkew(failure.primaryRoot)) {
      const guidance = `${configLoadFailureGuidance(failure.error, failure.primaryRoot, workdir)}${delegatedFailureSuffix(delegated)}`;
      return emitSessionWarning(host, `Factory hook runtime warning: ${guidance}`);
    }
    if (delegated.state === "failed") {
      return emitSessionWarning(host, `Factory hook runtime warning: ${delegated.reason}`);
    }
  }
  const context = buildSessionStartContext(workdir);
  if (!context) return 0;
  const encoded = HOST_HOOK_CODECS[host].encodeSessionContext(context);
  if (encoded !== undefined) await writeJson(encoded);
  return 0;
}

export function parseHookPayload(raw: string): { ok: true; payload: HookPayload } | { ok: false } {
  try {
    return { ok: true, payload: raw.trim() ? (JSON.parse(raw) as HookPayload) : {} };
  } catch {
    return { ok: false };
  }
}

export async function readHookStdin(): Promise<string> {
  return readStdin();
}

export async function runHostHookCli(argv: string[]): Promise<number> {
  const [hostArg, kindArg] = argv;
  if (
    !isHookHost(hostArg) ||
    (kindArg !== "guard" &&
      kindArg !== "session-start" &&
      kindArg !== "post-tool" &&
      kindArg !== "subagent-stop")
  ) {
    await writeFully(
      process.stderr,
      "usage: host-hook <host> <guard|session-start|post-tool|subagent-stop>\n",
    );
    return 64;
  }
  const host = hostArg;
  const kind = kindArg;
  const extended = kind === "post-tool" || kind === "subagent-stop";
  if (extended && !HOST_HOOK_CODECS[host].encodeExtendedHookDeny) {
    await writeFully(process.stderr, `${host} does not support ${kind} hooks\n`);
    return 64;
  }
  const raw = await readStdin();
  const parsed = parseHookPayload(raw);
  if (!parsed.ok || (extended && !isPlainObject(parsed.payload))) {
    if (extended) {
      return emitExtendedDeny(host, `sfactory ${kind} hook unavailable: malformed hook JSON input`);
    }
    if (kind === "guard") return emitGuardUnavailable(host, "malformed hook JSON input");
    return 0;
  }

  const delegated = await invokePrimaryRuntime(
    host,
    kind,
    parsed.payload,
    invocationDirectory(host, parsed.payload),
  );
  if (delegated.state === "failed") {
    if (extended) {
      return emitExtendedDeny(host, `sfactory ${kind} hook unavailable: ${delegated.reason}`);
    }
    if (kind === "guard") return emitGuardUnavailable(host, delegated.reason);
    return emitSessionWarning(host, `Factory hook runtime warning: ${delegated.reason}`);
  }
  if (delegated.state === "handled") return delegated.code;

  if (kind === "post-tool") return runHostPostTool(host, parsed.payload);
  if (kind === "subagent-stop") return runHostSubagentStop(host, parsed.payload);
  if (kind === "guard") {
    return runHostGuard(host, parsed.payload);
  }
  return runHostSessionStart(host, parsed.payload);
}

if (isDirectExecution(import.meta.url)) {
  void runHostHookCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
