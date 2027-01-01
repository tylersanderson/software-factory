import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
  closeSync,
} from "node:fs";
import path from "node:path";
import { FactoryError, factoryErrorCode } from "./errors.js";
import { ensureNoSymlinkPath } from "./fs-safety.js";
import { isRecord } from "./json-util.js";
import { withFactoryLock } from "./lock.js";

export const AUDIT_SCHEMA_VERSION = 1;
export const AUDIT_ENTRY_KIND = "sfactory.audit-entry";
export const AUDIT_LOG_RELATIVE_PATH = ".factory/audit/audit.jsonl";
export const AUDIT_GENESIS_PREV_HASH = "0".repeat(64);

export type AuditStepType = "agent" | "guard" | "human";
export type AuditAttempt = "first-pass" | "rerun";
export type AuditOutcome = "pass" | "fail_workflow" | "punch_to_human";

const AUDIT_STEP_TYPES: readonly AuditStepType[] = ["agent", "guard", "human"];
const AUDIT_ATTEMPTS: readonly AuditAttempt[] = ["first-pass", "rerun"];
const AUDIT_OUTCOMES: readonly AuditOutcome[] = ["pass", "fail_workflow", "punch_to_human"];
const AGENT_USAGE_FIELDS = [
  "model",
  "inputTokens",
  "outputTokens",
  "costUsd",
  "usageUnavailable",
] as const;

const AUDIT_ENTRY_FIELDS = new Set([
  "schemaVersion",
  "type",
  "seq",
  "prevHash",
  "entryHash",
  "runId",
  "timestamp",
  "step",
  "stepType",
  "attempt",
  "outcome",
  "intentionalFailure",
  "exitCode",
  "issueNumber",
  "prNumber",
  "inputHash",
  "outputHash",
  "detailCode",
  ...AGENT_USAGE_FIELDS,
]);

export interface AuditEntryInput {
  runId: string;
  step: string;
  stepType: AuditStepType;
  attempt: AuditAttempt;
  outcome: AuditOutcome;
  intentionalFailure: boolean;
  exitCode: number | null;
  timestamp?: string;
  issueNumber?: number;
  prNumber?: number;
  /** SHA-256 hex digest of gate inputs; raw untrusted text is never stored. */
  inputHash?: string;
  /** SHA-256 hex digest of gate outputs; raw command output is never stored. */
  outputHash?: string;
  detailCode?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  usageUnavailable?: boolean;
}

export interface AuditEntry extends AuditEntryInput {
  schemaVersion: typeof AUDIT_SCHEMA_VERSION;
  type: typeof AUDIT_ENTRY_KIND;
  seq: number;
  prevHash: string;
  entryHash: string;
  timestamp: string;
}

export interface AuditVerificationResult {
  entries: number;
  lastSeq?: number;
  lastHash?: string;
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function auditEntryHash(entry: Record<string, unknown>): string {
  const payload = { ...entry };
  delete payload.entryHash;
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

export function auditInputDigest(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function validateAuditShape(entry: Record<string, unknown>): string | undefined {
  if (entry.schemaVersion !== AUDIT_SCHEMA_VERSION) return "schemaVersion is not 1";
  if (entry.type !== AUDIT_ENTRY_KIND) return "type is not sfactory.audit-entry";
  if (!isPositiveInteger(entry.seq)) return "seq is not a positive integer";
  if (!isSha256Hex(entry.prevHash)) return "prevHash is not a sha256 hex digest";
  if (!isSha256Hex(entry.entryHash)) return "entryHash is not a sha256 hex digest";
  if (typeof entry.runId !== "string" || entry.runId.length === 0 || entry.runId.length > 200)
    return "runId is invalid";
  if (typeof entry.timestamp !== "string" || Number.isNaN(Date.parse(entry.timestamp)))
    return "timestamp is invalid";
  if (typeof entry.step !== "string" || !/^[a-z0-9][a-z0-9._-]{0,199}$/.test(entry.step))
    return "step is invalid";
  if (!(AUDIT_STEP_TYPES as readonly unknown[]).includes(entry.stepType))
    return "stepType is invalid";
  if (!(AUDIT_ATTEMPTS as readonly unknown[]).includes(entry.attempt)) return "attempt is invalid";
  if (!(AUDIT_OUTCOMES as readonly unknown[]).includes(entry.outcome)) return "outcome is invalid";
  if (typeof entry.intentionalFailure !== "boolean") return "intentionalFailure is invalid";
  if (
    entry.exitCode !== null &&
    !(Number.isInteger(entry.exitCode) && (entry.exitCode as number) >= 0)
  )
    return "exitCode is invalid";
  for (const key of ["issueNumber", "prNumber"] as const) {
    if (entry[key] !== undefined && !isPositiveInteger(entry[key])) return `${key} is invalid`;
  }
  for (const key of ["inputHash", "outputHash"] as const) {
    if (entry[key] !== undefined && !isSha256Hex(entry[key])) return `${key} is invalid`;
  }
  if (entry.detailCode !== undefined) {
    if (typeof entry.detailCode !== "string" || !/^[A-Z0-9_]{1,100}$/.test(entry.detailCode))
      return "detailCode is invalid";
  }
  for (const key of AGENT_USAGE_FIELDS) {
    if (entry[key] === undefined) continue;
    if (entry.stepType !== "agent") return `${key} is only permitted on agent steps`;
    if (key === "model") {
      if (typeof entry[key] !== "string" || entry[key].length === 0 || entry[key].length > 200)
        return "model is invalid";
    } else if (key === "usageUnavailable") {
      if (typeof entry[key] !== "boolean") return "usageUnavailable is invalid";
    } else if (!isNonNegativeNumber(entry[key])) {
      return `${key} is invalid`;
    }
  }
  for (const key of Object.keys(entry)) {
    if (!AUDIT_ENTRY_FIELDS.has(key)) return `unknown field ${key}`;
  }
  return undefined;
}

function validateAuditInput(input: AuditEntryInput): void {
  const candidate: Record<string, unknown> = {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    type: AUDIT_ENTRY_KIND,
    seq: 1,
    prevHash: AUDIT_GENESIS_PREV_HASH,
    entryHash: AUDIT_GENESIS_PREV_HASH,
    timestamp: input.timestamp ?? new Date().toISOString(),
    ...input,
  };
  const problem = validateAuditShape(candidate);
  if (problem) {
    throw new FactoryError("INVALID_INPUT", `audit entry is invalid: ${problem}`);
  }
}

function auditDirectory(root: string): string {
  return path.join(root, ".factory", "audit");
}

function auditLogPath(root: string): string {
  return path.join(root, AUDIT_LOG_RELATIVE_PATH);
}

function assertAuditContainment(root: string): void {
  ensureNoSymlinkPath(root, AUDIT_LOG_RELATIVE_PATH);
  const dir = auditDirectory(root);
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
    throw new FactoryError("INVALID_INPUT", "refusing to write through symlink: .factory/audit");
  }
  if (existsSync(auditLogPath(root)) && lstatSync(auditLogPath(root)).isSymbolicLink()) {
    throw new FactoryError(
      "INVALID_INPUT",
      "refusing to write through symlink: .factory/audit/audit.jsonl",
    );
  }
}

function readAuditLines(root: string): string[] {
  const file = auditLogPath(root);
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, "utf8");
  return raw.split("\n").filter((line) => line.length > 0);
}

function verifyAuditLines(lines: string[]): {
  entries: number;
  lastSeq?: number;
  lastHash?: string;
} {
  if (lines.length === 0) return { entries: 0 };
  let expectedPrev = AUDIT_GENESIS_PREV_HASH;
  for (const [index, line] of lines.entries()) {
    const seq = index + 1;
    const fail = (reason: string): never => {
      throw new FactoryError(
        "AUDIT_CORRUPT",
        `audit log ${AUDIT_LOG_RELATIVE_PATH} is corrupt at entry seq ${seq}: ${reason}`,
      );
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      fail("line is not valid JSON");
    }
    if (!isRecord(parsed)) fail("entry is not an object");
    const entry = parsed as Record<string, unknown>;
    if (JSON.stringify(entry) !== line) fail("entry does not round-trip its canonical record");
    const problem = validateAuditShape(entry);
    if (problem) fail(problem);
    if (entry.seq !== seq) fail(`seq ${String(entry.seq)} does not match expected seq ${seq}`);
    if (entry.prevHash !== expectedPrev) fail("prevHash does not match the previous entryHash");
    if (entry.entryHash !== auditEntryHash(entry))
      fail("entryHash does not match the entry payload");
    expectedPrev = entry.entryHash as string;
  }
  return { entries: lines.length, lastSeq: lines.length, lastHash: expectedPrev };
}

/**
 * Appends a schema-versioned, hash-chained audit record to
 * `.factory/audit/audit.jsonl`. Appends are serialized under the factory lock
 * and confined to owner-only permissions on POSIX; the audit log is local
 * tamper-evident workflow evidence, not portable authorization.
 */
export function appendAuditEntry(projectRoot: string, input: AuditEntryInput): AuditEntry {
  validateAuditInput(input);
  return withFactoryLock(projectRoot, "audit", () => {
    assertAuditContainment(projectRoot);
    const dir = auditDirectory(projectRoot);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") chmodSync(dir, 0o700);
    // A corrupt tail fails closed instead of silently extending a broken chain.
    const verified = verifyAuditLines(readAuditLines(projectRoot));
    const seq = verified.entries + 1;
    const prevHash = verified.lastHash ?? AUDIT_GENESIS_PREV_HASH;
    const partial: Record<string, unknown> = {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      type: AUDIT_ENTRY_KIND,
      seq,
      prevHash,
      runId: input.runId,
      timestamp: input.timestamp ?? new Date().toISOString(),
      step: input.step,
      stepType: input.stepType,
      attempt: input.attempt,
      outcome: input.outcome,
      intentionalFailure: input.intentionalFailure,
      exitCode: input.exitCode,
      ...(input.issueNumber !== undefined ? { issueNumber: input.issueNumber } : {}),
      ...(input.prNumber !== undefined ? { prNumber: input.prNumber } : {}),
      ...(input.inputHash !== undefined ? { inputHash: input.inputHash } : {}),
      ...(input.outputHash !== undefined ? { outputHash: input.outputHash } : {}),
      ...(input.detailCode !== undefined ? { detailCode: input.detailCode } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}),
      ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}),
      ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
      ...(input.usageUnavailable !== undefined ? { usageUnavailable: input.usageUnavailable } : {}),
    };
    const entry = { ...partial, entryHash: auditEntryHash(partial) } as AuditEntry;
    const file = auditLogPath(projectRoot);
    const fd = openSync(file, "a", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
    } finally {
      closeSync(fd);
    }
    if (process.platform !== "win32") chmodSync(file, 0o600);
    return entry;
  });
}

/**
 * Bounded, single-line, operator-facing description of an audit append failure.
 * Never includes gate payloads; only the error code and a truncated message.
 */
export function describeAuditAppendFailure(error: unknown): string {
  const code = factoryErrorCode(error);
  const raw = error instanceof Error ? error.message : String(error);
  // eslint-disable-next-line no-control-regex
  const message = raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  const bounded = message.length > 200 ? `${message.slice(0, 200)}...` : message;
  return `${code ? `${code}: ` : ""}${bounded}`;
}

/**
 * Read-only diagnostics for the audit store: containment, permissions,
 * readability, and chain integrity. Returns an empty list when the store is
 * absent or healthy. Used by `doctor`; `verifyAuditChain` remains fail-closed.
 */
export function inspectAuditStore(projectRoot: string): string[] {
  const problems: string[] = [];
  const dir = auditDirectory(projectRoot);
  const file = auditLogPath(projectRoot);
  try {
    assertAuditContainment(projectRoot);
  } catch (error) {
    problems.push(describeAuditAppendFailure(error));
    return problems;
  }
  if (!existsSync(dir)) return problems;
  if (process.platform !== "win32") {
    try {
      const dirMode = statSync(dir).mode & 0o777;
      if (dirMode & 0o077) {
        problems.push(
          `audit directory permissions ${dirMode.toString(8)} are broader than owner-only`,
        );
      }
      if (existsSync(file)) {
        const fileMode = statSync(file).mode & 0o777;
        if (fileMode & 0o077) {
          problems.push(
            `audit log permissions ${fileMode.toString(8)} are broader than owner-only`,
          );
        }
      }
    } catch (error) {
      problems.push(
        `cannot inspect audit store permissions (${describeAuditAppendFailure(error)})`,
      );
    }
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      problems.push("audit directory is not writable; audit evidence cannot be appended");
    }
  }
  try {
    verifyAuditChain(projectRoot);
  } catch (error) {
    problems.push(describeAuditAppendFailure(error));
  }
  return problems;
}

/**
 * Verifies the integrity of `.factory/audit/audit.jsonl`. A missing or empty
 * log is cleanly valid; any modified, deleted, inserted, reordered, or
 * malformed line fails closed with `AUDIT_CORRUPT`.
 */
export function verifyAuditChain(projectRoot: string): AuditVerificationResult {
  const file = auditLogPath(projectRoot);
  if (!existsSync(file)) return { entries: 0 };
  assertAuditContainment(projectRoot);
  return verifyAuditLines(readAuditLines(projectRoot));
}
