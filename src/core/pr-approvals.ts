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

/**
 * Approvals are evidence of a point-in-time human review, not a standing
 * authorization. A fixed read-time TTL bounds the window in which a stale or
 * tampered local artifact can authorize execution; operators re-approve after
 * expiry. Injectable clock parameters keep tests deterministic.
 */
export const DEFAULT_PR_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type PrExceptionKind = "untrusted" | "control-plane";

export interface PrApprovalArtifact {
  schemaVersion: 1;
  type: "sfactory.pr-approval";
  repository: string;
  prNumber: number;
  headRefOid: string;
  baseRefOid: string;
  exceptionKinds: PrExceptionKind[];
  approvedBy?: string;
  approvedAt: string;
  digest: string;
}

function canonicalArtifactPayload(artifact: Omit<PrApprovalArtifact, "digest">): string {
  return JSON.stringify({
    schemaVersion: artifact.schemaVersion,
    type: artifact.type,
    repository: artifact.repository,
    prNumber: artifact.prNumber,
    headRefOid: artifact.headRefOid.toLowerCase(),
    baseRefOid: artifact.baseRefOid.toLowerCase(),
    exceptionKinds: [...artifact.exceptionKinds].sort(),
    ...(artifact.approvedBy ? { approvedBy: artifact.approvedBy } : {}),
    approvedAt: artifact.approvedAt,
  });
}

export function approvalDigest(artifact: Omit<PrApprovalArtifact, "digest">): string {
  return createHash("sha256").update(canonicalArtifactPayload(artifact)).digest("hex");
}

function validOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
}

function validKind(value: unknown): value is PrExceptionKind {
  return value === "untrusted" || value === "control-plane";
}

export function parsePrApprovalArtifact(value: unknown): PrApprovalArtifact {
  if (!isRecord(value))
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact must be an object");
  if (value.schemaVersion !== 1)
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact schemaVersion must be 1");
  if (value.type !== "sfactory.pr-approval") {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact type is invalid");
  }
  if (typeof value.repository !== "string" || !value.repository) {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact repository is invalid");
  }
  if (!Number.isInteger(value.prNumber) || Number(value.prNumber) < 1) {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact PR number is invalid");
  }
  if (!validOid(value.headRefOid) || !validOid(value.baseRefOid)) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "approval artifact head/base commit IDs are invalid",
    );
  }
  if (
    !Array.isArray(value.exceptionKinds) ||
    value.exceptionKinds.length === 0 ||
    value.exceptionKinds.some((kind) => !validKind(kind)) ||
    new Set(value.exceptionKinds).size !== value.exceptionKinds.length
  ) {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact exceptionKinds are invalid");
  }
  if (typeof value.approvedAt !== "string" || Number.isNaN(Date.parse(value.approvedAt))) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "approval artifact approvedAt timestamp is invalid",
    );
  }
  if (Date.parse(value.approvedAt) > Date.now() + 5 * 60 * 1000) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "approval artifact approvedAt timestamp is in the future",
    );
  }
  if (value.approvedBy !== undefined && typeof value.approvedBy !== "string") {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact approvedBy is invalid");
  }
  if (typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) {
    throw new FactoryError("PR_APPROVAL_INVALID", "approval artifact digest is invalid");
  }
  const artifact: PrApprovalArtifact = {
    schemaVersion: 1,
    type: "sfactory.pr-approval",
    repository: value.repository,
    prNumber: Number(value.prNumber),
    headRefOid: value.headRefOid.toLowerCase(),
    baseRefOid: value.baseRefOid.toLowerCase(),
    exceptionKinds: [...(value.exceptionKinds as PrExceptionKind[])].sort(),
    ...(typeof value.approvedBy === "string" && value.approvedBy
      ? { approvedBy: value.approvedBy }
      : {}),
    approvedAt: value.approvedAt,
    digest: value.digest,
  };
  const { digest, ...withoutDigest } = artifact;
  if (approvalDigest(withoutDigest) !== digest) {
    throw new FactoryError(
      "PR_APPROVAL_INVALID",
      "approval artifact digest does not match its content",
    );
  }
  return artifact;
}

export function prApprovalDirectory(primaryRoot: string): string {
  return path.join(primaryRoot, ".factory", "approvals");
}

export function prApprovalPath(
  primaryRoot: string,
  artifact: Pick<PrApprovalArtifact, "digest">,
): string {
  return path.join(prApprovalDirectory(primaryRoot), `${artifact.digest}.json`);
}

export function writePrApprovalArtifact(
  primaryRoot: string,
  input: Omit<
    PrApprovalArtifact,
    "schemaVersion" | "type" | "digest" | "approvedAt" | "exceptionKinds"
  > & {
    exceptionKinds: PrExceptionKind[];
    approvedAt?: string;
  },
): { artifact: PrApprovalArtifact; path: string } {
  const base = {
    schemaVersion: 1 as const,
    type: "sfactory.pr-approval" as const,
    repository: input.repository,
    prNumber: input.prNumber,
    headRefOid: input.headRefOid.toLowerCase(),
    baseRefOid: input.baseRefOid.toLowerCase(),
    exceptionKinds: [...new Set(input.exceptionKinds)].sort(),
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
    approvedAt: input.approvedAt ?? new Date().toISOString(),
  };
  const artifact: PrApprovalArtifact = parsePrApprovalArtifact({
    ...base,
    digest: approvalDigest(base),
  });
  const filePath = prApprovalPath(primaryRoot, artifact);
  const relativeFile = normalizeRelative(path.relative(primaryRoot, filePath));
  // Never write through a symlinked .factory/approvals chain: a symlinked
  // parent would silently redirect the approval evidence outside the trust
  // boundary of the primary checkout.
  ensureNoSymlinkPath(primaryRoot, relativeFile);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(path.dirname(filePath), 0o700);
  }
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(artifact, null, 2)}\n`, {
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
  return { artifact, path: filePath };
}

export interface PrApprovalRequirement {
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

function approvalDirectoryContainmentProblem(primaryRoot: string): string | undefined {
  const directory = prApprovalDirectory(primaryRoot);
  return pathIsSymlink(path.dirname(directory)) || pathIsSymlink(directory)
    ? "approval artifact path contains a symlink; refusing to trust it"
    : undefined;
}

export function findMatchingPrApproval(
  primaryRoot: string,
  requirement: PrApprovalRequirement,
  options: { nowMs?: number; ttlMs?: number } = {},
): { approved: boolean; problems: string[]; artifactPath?: string; headBaseMismatch?: boolean } {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_PR_APPROVAL_TTL_MS;
  const directory = prApprovalDirectory(primaryRoot);
  // Approval evidence is only trustworthy when its containment path is exactly
  // what the factory wrote: no symlinks redirecting reads elsewhere, and no
  // group/other permissions that would let another local principal replace or
  // plant artifacts.
  const containmentProblem = approvalDirectoryContainmentProblem(primaryRoot);
  if (containmentProblem) {
    return {
      approved: false,
      problems: [containmentProblem],
    };
  }
  if (!existsSync(directory)) {
    return { approved: false, problems: ["no local approval artifacts exist"] };
  }
  if (groupOrOtherPermitted(directory)) {
    return {
      approved: false,
      problems: [
        "approval artifact directory permissions are too broad; re-create approvals through the factory approval command",
      ],
    };
  }
  const problems: string[] = [];
  let headBaseMismatch = false;
  let exactCommitArtifactSeen = false;
  const required = new Set(requirement.exceptionKinds);
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      problems.push(`ignoring symlinked approval artifact ${file}`);
      continue;
    }
    if (groupOrOtherPermitted(filePath)) {
      problems.push(`ignoring approval artifact ${file} with group/other permissions`);
      continue;
    }
    let artifact: PrApprovalArtifact;
    try {
      artifact = parsePrApprovalArtifact(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
    } catch (error) {
      problems.push(
        `ignoring malformed approval artifact ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (file !== `${artifact.digest}.json`) {
      problems.push(`ignoring approval artifact ${file}: filename does not match its digest`);
      continue;
    }
    const ageMs = nowMs - Date.parse(artifact.approvedAt);
    if (ageMs > ttlMs) {
      problems.push(`ignoring expired approval artifact ${file}`);
      continue;
    }
    const sameRepositoryAndPr =
      artifact.repository === requirement.repository && artifact.prNumber === requirement.prNumber;
    const sameCommits =
      artifact.headRefOid.toLowerCase() === requirement.headRefOid.toLowerCase() &&
      artifact.baseRefOid.toLowerCase() === requirement.baseRefOid.toLowerCase();
    if (!sameRepositoryAndPr || !sameCommits) {
      if (sameRepositoryAndPr) headBaseMismatch = true;
      continue;
    }
    exactCommitArtifactSeen = true;
    const missing = [...required].filter((kind) => !artifact.exceptionKinds.includes(kind));
    if (missing.length === 0) return { approved: true, problems, artifactPath: filePath };
    problems.push(`approval artifact ${file} does not approve: ${missing.join(", ")}`);
  }
  if (problems.length === 0) {
    problems.push("no approval artifact matches this repository, PR, head commit, and base commit");
  }
  return {
    approved: false,
    problems,
    ...(headBaseMismatch && !exactCommitArtifactSeen ? { headBaseMismatch } : {}),
  };
}

export interface ListedPrApproval {
  artifact?: PrApprovalArtifact;
  path: string;
  file: string;
  malformed?: string;
}

export function listPrApprovals(primaryRoot: string): ListedPrApproval[] {
  const directory = prApprovalDirectory(primaryRoot);
  const containmentProblem = approvalDirectoryContainmentProblem(primaryRoot);
  if (containmentProblem) {
    throw new FactoryError("PR_APPROVAL_INVALID", containmentProblem);
  }
  if (!existsSync(directory)) return [];
  const results: ListedPrApproval[] = [];
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      results.push({
        path: filePath,
        file,
        malformed: "symlinked approval artifacts are never trusted",
      });
      continue;
    }
    try {
      results.push({
        artifact: parsePrApprovalArtifact(JSON.parse(readFileSync(filePath, "utf8")) as unknown),
        path: filePath,
        file,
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

export function revokePrApprovals(
  primaryRoot: string,
  prNumber: number,
): { removed: string[]; kept: number } {
  const removed: string[] = [];
  let kept = 0;
  for (const entry of listPrApprovals(primaryRoot)) {
    if (entry.artifact && entry.artifact.prNumber === prNumber) {
      rmSync(entry.path, { force: true });
      removed.push(entry.path);
    } else {
      kept += 1;
    }
  }
  return { removed, kept };
}

export interface PrunePrApprovalsEntry {
  file: string;
  path: string;
  reason: "expired" | "malformed" | "digest-mismatch";
  prNumber?: number;
  approvedAt?: string;
}

export interface PrunePrApprovalsResult {
  dryRun: boolean;
  removed: PrunePrApprovalsEntry[];
  kept: number;
}

export function prunePrApprovals(
  primaryRoot: string,
  options: {
    dryRun?: boolean;
    includeMalformed?: boolean;
    nowMs?: number;
    ttlMs?: number;
  } = {},
): PrunePrApprovalsResult {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_PR_APPROVAL_TTL_MS;
  const dryRun = options.dryRun === true;
  const includeMalformed = options.includeMalformed === true;
  const directory = prApprovalDirectory(primaryRoot);
  const removed: PrunePrApprovalsEntry[] = [];
  let kept = 0;
  const containmentProblem = approvalDirectoryContainmentProblem(primaryRoot);
  if (containmentProblem) {
    throw new FactoryError("PR_APPROVAL_INVALID", containmentProblem);
  }
  if (!existsSync(directory)) return { dryRun, removed, kept };
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".json")) {
      kept += 1;
      continue;
    }
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      if (includeMalformed) {
        removed.push({ file, path: filePath, reason: "malformed" });
        if (!dryRun) rmSync(filePath, { force: true });
      } else {
        kept += 1;
      }
      continue;
    }
    let artifact: PrApprovalArtifact;
    try {
      artifact = parsePrApprovalArtifact(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
    } catch {
      if (includeMalformed) {
        removed.push({
          file,
          path: filePath,
          reason: "malformed",
        });
        if (!dryRun) rmSync(filePath, { force: true });
      } else {
        kept += 1;
      }
      continue;
    }
    if (file !== `${artifact.digest}.json`) {
      if (includeMalformed) {
        removed.push({
          file,
          path: filePath,
          reason: "digest-mismatch",
          prNumber: artifact.prNumber,
          approvedAt: artifact.approvedAt,
        });
        if (!dryRun) rmSync(filePath, { force: true });
      } else {
        kept += 1;
      }
      continue;
    }
    if (nowMs - Date.parse(artifact.approvedAt) > ttlMs) {
      removed.push({
        file,
        path: filePath,
        reason: "expired",
        prNumber: artifact.prNumber,
        approvedAt: artifact.approvedAt,
      });
      if (!dryRun) rmSync(filePath, { force: true });
      continue;
    }
    kept += 1;
  }
  return { dryRun, removed, kept };
}
