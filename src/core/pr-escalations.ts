import { createHash, randomUUID } from "node:crypto";
import { FactoryError } from "./errors.js";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { isRecord } from "./json-util.js";
import { ensureNoSymlinkPath, normalizeRelative } from "./fs-safety.js";
import type { PrExceptionKind } from "./pr-approvals.js";

/**
 * Escalation records order operator approval: `pr request-approval` writes a
 * digest-verified record bound to the exact inspected head/base commits, and
 * interactive `pr approve` refuses to run until a matching fresh record exists.
 * Like approval artifacts, records are local proof-of-intent, not portable
 * authorization. A fixed TTL bounds how long a stale record can gate approval;
 * injectable clock parameters keep tests deterministic.
 */
export const DEFAULT_PR_ESCALATION_TTL_MS = 24 * 60 * 60 * 1000;

export interface PrEscalationRecord {
  schemaVersion: 1;
  type: "sfactory.pr-escalation";
  repository: string;
  prNumber: number;
  headRefOid: string;
  baseRefOid: string;
  exceptionKinds: PrExceptionKind[];
  requestedBy?: string;
  requestedAt: string;
  digest: string;
}

function canonicalRecordPayload(record: Omit<PrEscalationRecord, "digest">): string {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    type: record.type,
    repository: record.repository,
    prNumber: record.prNumber,
    headRefOid: record.headRefOid.toLowerCase(),
    baseRefOid: record.baseRefOid.toLowerCase(),
    exceptionKinds: [...record.exceptionKinds].sort(),
    ...(record.requestedBy ? { requestedBy: record.requestedBy } : {}),
    requestedAt: record.requestedAt,
  });
}

export function escalationDigest(record: Omit<PrEscalationRecord, "digest">): string {
  return createHash("sha256").update(canonicalRecordPayload(record)).digest("hex");
}

function validOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
}

function validKind(value: unknown): value is PrExceptionKind {
  return value === "untrusted" || value === "control-plane";
}

export function parsePrEscalationRecord(value: unknown): PrEscalationRecord {
  if (!isRecord(value))
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record must be an object");
  if (value.schemaVersion !== 1)
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record schemaVersion must be 1");
  if (value.type !== "sfactory.pr-escalation") {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record type is invalid");
  }
  if (typeof value.repository !== "string" || !value.repository) {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record repository is invalid");
  }
  if (!Number.isInteger(value.prNumber) || Number(value.prNumber) < 1) {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record PR number is invalid");
  }
  if (!validOid(value.headRefOid) || !validOid(value.baseRefOid)) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "escalation record head/base commit IDs are invalid",
    );
  }
  if (
    !Array.isArray(value.exceptionKinds) ||
    value.exceptionKinds.length === 0 ||
    value.exceptionKinds.some((kind) => !validKind(kind)) ||
    new Set(value.exceptionKinds).size !== value.exceptionKinds.length
  ) {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record exceptionKinds are invalid");
  }
  if (typeof value.requestedAt !== "string" || Number.isNaN(Date.parse(value.requestedAt))) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "escalation record requestedAt timestamp is invalid",
    );
  }
  if (Date.parse(value.requestedAt) > Date.now() + 5 * 60 * 1000) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "escalation record requestedAt timestamp is in the future",
    );
  }
  if (value.requestedBy !== undefined && typeof value.requestedBy !== "string") {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record requestedBy is invalid");
  }
  if (typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) {
    throw new FactoryError("PR_APPROVAL_INVALID", "escalation record digest is invalid");
  }
  const record: PrEscalationRecord = {
    schemaVersion: 1,
    type: "sfactory.pr-escalation",
    repository: value.repository,
    prNumber: Number(value.prNumber),
    headRefOid: value.headRefOid.toLowerCase(),
    baseRefOid: value.baseRefOid.toLowerCase(),
    exceptionKinds: [...(value.exceptionKinds as PrExceptionKind[])].sort(),
    ...(typeof value.requestedBy === "string" && value.requestedBy
      ? { requestedBy: value.requestedBy }
      : {}),
    requestedAt: value.requestedAt,
    digest: value.digest,
  };
  const { digest, ...withoutDigest } = record;
  if (escalationDigest(withoutDigest) !== digest) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "escalation record digest does not match its content",
    );
  }
  return record;
}

export function prEscalationDirectory(primaryRoot: string): string {
  return path.join(primaryRoot, ".factory", "escalations");
}

export function prEscalationPath(
  primaryRoot: string,
  record: Pick<PrEscalationRecord, "digest">,
): string {
  return path.join(prEscalationDirectory(primaryRoot), `${record.digest}.json`);
}

export function writePrEscalationRecord(
  primaryRoot: string,
  input: Omit<
    PrEscalationRecord,
    "schemaVersion" | "type" | "digest" | "requestedAt" | "exceptionKinds"
  > & {
    exceptionKinds: PrExceptionKind[];
    requestedAt?: string;
  },
): { record: PrEscalationRecord; path: string } {
  const base = {
    schemaVersion: 1 as const,
    type: "sfactory.pr-escalation" as const,
    repository: input.repository,
    prNumber: input.prNumber,
    headRefOid: input.headRefOid.toLowerCase(),
    baseRefOid: input.baseRefOid.toLowerCase(),
    exceptionKinds: [...new Set(input.exceptionKinds)].sort(),
    ...(input.requestedBy ? { requestedBy: input.requestedBy } : {}),
    requestedAt: input.requestedAt ?? new Date().toISOString(),
  };
  const record: PrEscalationRecord = parsePrEscalationRecord({
    ...base,
    digest: escalationDigest(base),
  });
  const filePath = prEscalationPath(primaryRoot, record);
  const relativeFile = normalizeRelative(path.relative(primaryRoot, filePath));
  // Never write through a symlinked .factory/escalations chain: a symlinked
  // parent would silently redirect the escalation record outside the trust
  // boundary of the primary checkout.
  ensureNoSymlinkPath(primaryRoot, relativeFile);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(path.dirname(filePath), 0o700);
  }
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporary, filePath);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Preserve the original write/rename failure.
    }
    throw error;
  }
  // Keep the escalation store self-cleaning: expired digest-valid records can
  // never satisfy the ordering gate again, so renewing removes them. Malformed
  // or symlinked entries are left for doctor to report rather than deleted
  // silently.
  const nowMs = Date.now();
  for (const file of readdirSync(path.dirname(filePath))) {
    if (!file.endsWith(".json") || file === path.basename(filePath)) continue;
    const candidate = path.join(path.dirname(filePath), file);
    if (pathIsSymlink(candidate)) continue;
    try {
      const existing = parsePrEscalationRecord(
        JSON.parse(readFileSync(candidate, "utf8")) as unknown,
      );
      if (
        file === `${existing.digest}.json` &&
        nowMs - Date.parse(existing.requestedAt) > DEFAULT_PR_ESCALATION_TTL_MS
      ) {
        rmSync(candidate, { force: true });
      }
    } catch {
      // Malformed entries stay for doctor hygiene reporting.
    }
  }
  return { record, path: filePath };
}

export interface ListedPrEscalation {
  record?: PrEscalationRecord;
  path: string;
  file: string;
  malformed?: string;
  expired?: boolean;
}

export function listPrEscalations(
  primaryRoot: string,
  options: { nowMs?: number; ttlMs?: number } = {},
): ListedPrEscalation[] {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_PR_ESCALATION_TTL_MS;
  const directory = prEscalationDirectory(primaryRoot);
  const containmentProblem = escalationDirectoryContainmentProblem(primaryRoot);
  if (containmentProblem) {
    throw new FactoryError("PR_APPROVAL_INVALID", containmentProblem);
  }
  if (!existsSync(directory)) return [];
  const results: ListedPrEscalation[] = [];
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      results.push({
        path: filePath,
        file,
        malformed: "symlinked escalation records are never trusted",
      });
      continue;
    }
    try {
      const record = parsePrEscalationRecord(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
      results.push({
        record,
        path: filePath,
        file,
        expired: nowMs - Date.parse(record.requestedAt) > ttlMs,
      });
    } catch (error) {
      results.push({
        path: filePath,
        file,
        malformed: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

export interface PrEscalationRequirement {
  repository: string;
  prNumber: number;
  headRefOid: string;
  baseRefOid: string;
  exceptionKinds: PrExceptionKind[];
}

function pathIsSymlink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function groupOrOtherPermitted(target: string): boolean {
  if (process.platform === "win32") return false;
  try {
    return (lstatSync(target).mode & 0o077) !== 0;
  } catch {
    return false;
  }
}

function escalationDirectoryContainmentProblem(primaryRoot: string): string | undefined {
  const directory = prEscalationDirectory(primaryRoot);
  return pathIsSymlink(path.dirname(directory)) || pathIsSymlink(directory)
    ? "escalation record path contains a symlink; refusing to trust it"
    : undefined;
}

export function findMatchingPrEscalation(
  primaryRoot: string,
  requirement: PrEscalationRequirement,
  options: { nowMs?: number; ttlMs?: number } = {},
): { matched: boolean; problems: string[]; recordPath?: string; headBaseMismatch?: boolean } {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_PR_ESCALATION_TTL_MS;
  const directory = prEscalationDirectory(primaryRoot);
  // Escalation records are only trustworthy when their containment path is
  // exactly what the factory wrote: no symlinks redirecting reads elsewhere,
  // and no group/other permissions that would let another local principal
  // replace or plant records.
  const containmentProblem = escalationDirectoryContainmentProblem(primaryRoot);
  if (containmentProblem) {
    return {
      matched: false,
      problems: [containmentProblem],
    };
  }
  if (!existsSync(directory)) {
    return { matched: false, problems: ["no local escalation records exist"] };
  }
  if (groupOrOtherPermitted(directory)) {
    return {
      matched: false,
      problems: [
        "escalation record directory permissions are too broad; re-create escalations through the request-approval command",
      ],
    };
  }
  let files: string[];
  try {
    files = readdirSync(directory).sort();
  } catch {
    return {
      matched: false,
      problems: ["escalation record path is unreadable or is not a directory"],
    };
  }
  const problems: string[] = [];
  let headBaseMismatch = false;
  const required = new Set(requirement.exceptionKinds);
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      problems.push(`ignoring symlinked escalation record ${file}`);
      continue;
    }
    if (groupOrOtherPermitted(filePath)) {
      problems.push(`ignoring escalation record ${file} with group/other permissions`);
      continue;
    }
    let record: PrEscalationRecord;
    try {
      record = parsePrEscalationRecord(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
    } catch (error) {
      problems.push(
        `ignoring malformed escalation record ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (file !== `${record.digest}.json`) {
      problems.push(`ignoring escalation record ${file}: filename does not match its digest`);
      continue;
    }
    const ageMs = nowMs - Date.parse(record.requestedAt);
    if (ageMs > ttlMs) {
      problems.push(`ignoring expired escalation record ${file}`);
      continue;
    }
    const sameRepositoryAndPr =
      record.repository === requirement.repository && record.prNumber === requirement.prNumber;
    const sameCommits =
      record.headRefOid.toLowerCase() === requirement.headRefOid.toLowerCase() &&
      record.baseRefOid.toLowerCase() === requirement.baseRefOid.toLowerCase();
    if (!sameRepositoryAndPr || !sameCommits) {
      if (sameRepositoryAndPr) {
        headBaseMismatch = true;
        problems.push(
          `escalation record ${file} is bound to different head/base commits; re-run request-approval`,
        );
      }
      continue;
    }
    const missing = [...required].filter((kind) => !record.exceptionKinds.includes(kind));
    if (missing.length === 0) return { matched: true, problems, recordPath: filePath };
    problems.push(`escalation record ${file} does not cover: ${missing.join(", ")}`);
  }
  if (problems.length === 0) {
    problems.push("no escalation record matches this repository, PR, head commit, and base commit");
  }
  return {
    matched: false,
    problems,
    ...(headBaseMismatch ? { headBaseMismatch } : {}),
  };
}
