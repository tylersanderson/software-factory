import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FactoryError } from "./errors.js";
import { ensureNoSymlinkPath } from "./fs-safety.js";
import { isRecord } from "./json-util.js";
import { withFactoryLock } from "./lock.js";

export const WORKFLOW_SENTINEL_SCHEMA_VERSION = 1;
export const WORKFLOW_SENTINEL_KIND = "sfactory.workflow-sentinel";
export const WORKFLOW_SENTINELS_RELATIVE_DIR = ".factory/sentinels";

export const WORKFLOW_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
export const WORKFLOW_STEP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,199}$/;

const SHA256_HEX = /^[0-9a-f]{64}$/;

const SENTINEL_FIELDS = new Set([
  "schemaVersion",
  "type",
  "runId",
  "stepId",
  "stepType",
  "issueNumber",
  "outputHash",
  "createdAt",
  "sentinelDigest",
]);

export interface WorkflowSentinel {
  schemaVersion: typeof WORKFLOW_SENTINEL_SCHEMA_VERSION;
  type: typeof WORKFLOW_SENTINEL_KIND;
  runId: string;
  stepId: string;
  stepType: "guard";
  issueNumber?: number;
  outputHash: string;
  createdAt: string;
  sentinelDigest: string;
}

export interface WorkflowSentinelInput {
  runId: string;
  stepId: string;
  issueNumber?: number;
  /** SHA-256 hex digest of the guard step's captured output. */
  outputHash: string;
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

function sentinelDigest(payload: Record<string, unknown>): string {
  const record = { ...payload };
  delete record.sentinelDigest;
  return createHash("sha256").update(canonicalJson(record), "utf8").digest("hex");
}

function validateSentinelShape(record: Record<string, unknown>): string | undefined {
  if (record.schemaVersion !== WORKFLOW_SENTINEL_SCHEMA_VERSION) return "schemaVersion is not 1";
  if (record.type !== WORKFLOW_SENTINEL_KIND) return "type is not sfactory.workflow-sentinel";
  if (typeof record.runId !== "string" || !WORKFLOW_RUN_ID_PATTERN.test(record.runId))
    return "runId is invalid";
  if (typeof record.stepId !== "string" || !WORKFLOW_STEP_ID_PATTERN.test(record.stepId))
    return "stepId is invalid";
  if (record.stepType !== "guard") return "stepType is not guard";
  if (record.issueNumber !== undefined) {
    if (!Number.isInteger(record.issueNumber) || (record.issueNumber as number) <= 0)
      return "issueNumber is invalid";
  }
  if (typeof record.outputHash !== "string" || !SHA256_HEX.test(record.outputHash))
    return "outputHash is not a sha256 hex digest";
  if (typeof record.createdAt !== "string" || Number.isNaN(Date.parse(record.createdAt)))
    return "createdAt is invalid";
  if (typeof record.sentinelDigest !== "string" || !SHA256_HEX.test(record.sentinelDigest))
    return "sentinelDigest is not a sha256 hex digest";
  for (const key of Object.keys(record)) {
    if (!SENTINEL_FIELDS.has(key)) return `unknown field ${key}`;
  }
  return undefined;
}

function sentinelsDir(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "sentinels");
}

function sentinelRelativePath(runId: string, stepId: string): string {
  return `${WORKFLOW_SENTINELS_RELATIVE_DIR}/${runId}/${stepId}.json`;
}

function assertSentinelContainment(projectRoot: string, relativePath: string): void {
  ensureNoSymlinkPath(projectRoot, relativePath);
  const dir = sentinelsDir(projectRoot);
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
    throw new FactoryError("INVALID_INPUT", "refusing to trust symlinked .factory/sentinels");
  }
}

export function sentinelPathFor(projectRoot: string, runId: string, stepId: string): string {
  return path.join(projectRoot, sentinelRelativePath(runId, stepId));
}

/**
 * Writes a guard-only, digest-bound sentinel under
 * `.factory/sentinels/<runId>/<stepId>.json` with owner-only permissions.
 * Writes are serialized under the factory lock, refuse symlinked paths, and
 * refuse to overwrite an existing sentinel: a sentinel is single-emission
 * evidence for one run/step pair, so replacement is treated as tampering.
 */
export function writeGuardSentinel(
  projectRoot: string,
  input: WorkflowSentinelInput,
): WorkflowSentinel {
  if (!WORKFLOW_RUN_ID_PATTERN.test(input.runId)) {
    throw new FactoryError("INVALID_INPUT", `workflow runId is invalid: ${input.runId}`);
  }
  if (!WORKFLOW_STEP_ID_PATTERN.test(input.stepId)) {
    throw new FactoryError("INVALID_INPUT", `workflow stepId is invalid: ${input.stepId}`);
  }
  if (!SHA256_HEX.test(input.outputHash)) {
    throw new FactoryError("INVALID_INPUT", "sentinel outputHash must be a sha256 hex digest");
  }
  const relativePath = sentinelRelativePath(input.runId, input.stepId);
  return withFactoryLock(projectRoot, "sentinels", () => {
    assertSentinelContainment(projectRoot, relativePath);
    const target = sentinelPathFor(projectRoot, input.runId, input.stepId);
    if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
      throw new FactoryError(
        "INVALID_INPUT",
        `sentinel already exists for run ${input.runId} step ${input.stepId}; refusing to overwrite tamper-evident evidence`,
      );
    }
    const payload: Record<string, unknown> = {
      schemaVersion: WORKFLOW_SENTINEL_SCHEMA_VERSION,
      type: WORKFLOW_SENTINEL_KIND,
      runId: input.runId,
      stepId: input.stepId,
      stepType: "guard",
      ...(input.issueNumber !== undefined ? { issueNumber: input.issueNumber } : {}),
      outputHash: input.outputHash,
      createdAt: new Date().toISOString(),
    };
    const sentinel = { ...payload, sentinelDigest: sentinelDigest(payload) } as WorkflowSentinel;
    const runDir = path.dirname(target);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") chmodSync(runDir, 0o700);
    writeFileSync(target, `${JSON.stringify(sentinel, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    return sentinel;
  });
}

/**
 * Verifies a guard sentinel for `runId`/`stepId` fail-closed. Missing, empty,
 * malformed, digest-tampered, non-guard, mismatched run/step/issue, overly
 * permissive, or symlinked sentinels all reject with INVALID_INPUT.
 */
export function verifyGuardSentinel(
  projectRoot: string,
  expected: { runId: string; stepId: string; issueNumber?: number },
): WorkflowSentinel {
  const relativePath = sentinelRelativePath(expected.runId, expected.stepId);
  assertSentinelContainment(projectRoot, relativePath);
  const target = sentinelPathFor(projectRoot, expected.runId, expected.stepId);
  const fail = (reason: string): never => {
    throw new FactoryError(
      "INVALID_INPUT",
      `sentinel verification failed for run ${expected.runId} step ${expected.stepId}: ${reason}`,
    );
  };
  let stat: ReturnType<typeof lstatSync> | undefined;
  try {
    stat = lstatSync(target);
  } catch {
    stat = undefined;
  }
  if (stat === undefined) return fail("sentinel file is missing");
  if (stat.isSymbolicLink()) return fail("sentinel file is a symlink");
  if (!stat.isFile()) return fail("sentinel path is not a regular file");
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    return fail("sentinel file permissions are broader than owner-only");
  }
  const raw = readFileSync(target, "utf8");
  if (raw.trim().length === 0) return fail("sentinel file is empty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("sentinel file is not valid JSON");
  }
  if (!isRecord(parsed)) return fail("sentinel file is not a JSON object");
  const problem = validateSentinelShape(parsed);
  if (problem !== undefined) return fail(`sentinel is malformed: ${problem}`);
  const sentinel = parsed as unknown as WorkflowSentinel;
  if (sentinel.runId !== expected.runId) return fail("sentinel runId does not match");
  if (sentinel.stepId !== expected.stepId) return fail("sentinel stepId does not match");
  if (expected.issueNumber !== undefined && sentinel.issueNumber !== expected.issueNumber) {
    return fail("sentinel issueNumber does not match");
  }
  if (sentinel.sentinelDigest !== sentinelDigest(parsed)) {
    return fail("sentinel digest does not match the recorded payload");
  }
  return sentinel;
}
