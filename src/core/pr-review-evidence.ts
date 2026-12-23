import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { FactoryError } from "./errors.js";
import { ensureNoSymlinkPath, normalizeRelative } from "./fs-safety.js";
import { isRecord } from "./json-util.js";
import { writeFileAtomicBuffer } from "./worktree-state.js";

export interface PrReviewFindingCounts {
  standards: number;
  spec: number;
}

export interface PrReviewEvidence {
  schemaVersion: 1;
  type: "sfactory.pr-review-evidence";
  repository: string;
  specIssue: number;
  mergeBaseOid: string;
  headOid: string;
  findingCounts: PrReviewFindingCounts;
  skill: string;
  packageVersion: string;
  reviewedAt: string;
  digest: string;
}

export type PrReviewEvidenceStatus = "missing" | "fresh" | "stale";

export interface PrReviewEvidenceAssessment {
  status: PrReviewEvidenceStatus;
  problems: string[];
  evidencePath?: string;
  evidence?: PrReviewEvidence;
}

function canonicalEvidencePayload(evidence: Omit<PrReviewEvidence, "digest">): string {
  return JSON.stringify({
    schemaVersion: evidence.schemaVersion,
    type: evidence.type,
    repository: evidence.repository,
    specIssue: evidence.specIssue,
    mergeBaseOid: evidence.mergeBaseOid.toLowerCase(),
    headOid: evidence.headOid.toLowerCase(),
    findingCounts: {
      standards: evidence.findingCounts.standards,
      spec: evidence.findingCounts.spec,
    },
    skill: evidence.skill,
    packageVersion: evidence.packageVersion,
    reviewedAt: evidence.reviewedAt,
  });
}

export function prReviewEvidenceDigest(evidence: Omit<PrReviewEvidence, "digest">): string {
  return createHash("sha256").update(canonicalEvidencePayload(evidence)).digest("hex");
}

function validOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
}

function validCompactToken(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function validCount(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;
}

export function parsePrReviewEvidence(value: unknown): PrReviewEvidence {
  if (!isRecord(value)) {
    throw new FactoryError("INVALID_INPUT", "review evidence must be an object");
  }
  if (value.schemaVersion !== 1) {
    throw new FactoryError("INVALID_INPUT", "review evidence schemaVersion must be 1");
  }
  if (value.type !== "sfactory.pr-review-evidence") {
    throw new FactoryError("INVALID_INPUT", "review evidence type is invalid");
  }
  if (!validCompactToken(value.repository, 200)) {
    throw new FactoryError("INVALID_INPUT", "review evidence repository is invalid");
  }
  if (!Number.isSafeInteger(value.specIssue) || Number(value.specIssue) < 1) {
    throw new FactoryError("INVALID_INPUT", "review evidence spec issue is invalid");
  }
  if (!validOid(value.mergeBaseOid) || !validOid(value.headOid)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "review evidence merge-base/head commit IDs are invalid",
    );
  }
  if (
    !isRecord(value.findingCounts) ||
    !validCount(value.findingCounts.standards) ||
    !validCount(value.findingCounts.spec)
  ) {
    throw new FactoryError("INVALID_INPUT", "review evidence finding counts are invalid");
  }
  if (!validCompactToken(value.skill, 100) || !validCompactToken(value.packageVersion, 100)) {
    throw new FactoryError("INVALID_INPUT", "review evidence skill/package version is invalid");
  }
  if (typeof value.reviewedAt !== "string" || Number.isNaN(Date.parse(value.reviewedAt))) {
    throw new FactoryError("INVALID_INPUT", "review evidence reviewedAt timestamp is invalid");
  }
  if (Date.parse(value.reviewedAt) > Date.now() + 5 * 60 * 1000) {
    throw new FactoryError(
      "INVALID_INPUT",
      "review evidence reviewedAt timestamp is in the future",
    );
  }
  if (typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) {
    throw new FactoryError("INVALID_INPUT", "review evidence digest is invalid");
  }
  const evidence: PrReviewEvidence = {
    schemaVersion: 1,
    type: "sfactory.pr-review-evidence",
    repository: value.repository,
    specIssue: Number(value.specIssue),
    mergeBaseOid: value.mergeBaseOid.toLowerCase(),
    headOid: value.headOid.toLowerCase(),
    findingCounts: {
      standards: value.findingCounts.standards,
      spec: value.findingCounts.spec,
    },
    skill: value.skill,
    packageVersion: value.packageVersion,
    reviewedAt: value.reviewedAt,
    digest: value.digest,
  };
  const { digest, ...withoutDigest } = evidence;
  if (prReviewEvidenceDigest(withoutDigest) !== digest) {
    throw new FactoryError("INVALID_INPUT", "review evidence digest does not match its content");
  }
  return evidence;
}

export function prReviewEvidenceDirectory(primaryRoot: string): string {
  return path.join(primaryRoot, ".factory", "reviews");
}

export function prReviewEvidencePath(
  primaryRoot: string,
  evidence: Pick<PrReviewEvidence, "digest">,
): string {
  return path.join(prReviewEvidenceDirectory(primaryRoot), `${evidence.digest}.json`);
}

export function writePrReviewEvidence(
  primaryRoot: string,
  input: Omit<PrReviewEvidence, "schemaVersion" | "type" | "digest" | "reviewedAt"> & {
    reviewedAt?: string;
  },
): { evidence: PrReviewEvidence; path: string } {
  const base = {
    schemaVersion: 1 as const,
    type: "sfactory.pr-review-evidence" as const,
    repository: input.repository,
    specIssue: input.specIssue,
    mergeBaseOid: input.mergeBaseOid.toLowerCase(),
    headOid: input.headOid.toLowerCase(),
    findingCounts: {
      standards: input.findingCounts.standards,
      spec: input.findingCounts.spec,
    },
    skill: input.skill,
    packageVersion: input.packageVersion,
    reviewedAt: input.reviewedAt ?? new Date().toISOString(),
  };
  const evidence = parsePrReviewEvidence({ ...base, digest: prReviewEvidenceDigest(base) });
  const filePath = prReviewEvidencePath(primaryRoot, evidence);
  const relativeFile = normalizeRelative(path.relative(primaryRoot, filePath));
  // Review evidence is workflow metadata rather than approval authority, but
  // it still must stay inside the trusted primary checkout's documented store.
  ensureNoSymlinkPath(primaryRoot, relativeFile);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(path.dirname(filePath), 0o700);
  writeFileAtomicBuffer(filePath, Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`), 0o600);
  return { evidence, path: filePath };
}

function pathIsSymlink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function readEvidence(primaryRoot: string): {
  entries: { evidence: PrReviewEvidence; path: string; file: string }[];
  problems: string[];
} {
  const directory = prReviewEvidenceDirectory(primaryRoot);
  if (!existsSync(directory)) return { entries: [], problems: [] };
  if (pathIsSymlink(path.dirname(directory)) || pathIsSymlink(directory)) {
    return {
      entries: [],
      problems: ["review evidence path contains a symlink; refusing to trust it"],
    };
  }
  const entries: { evidence: PrReviewEvidence; path: string; file: string }[] = [];
  const problems: string[] = [];
  let files: string[];
  try {
    files = readdirSync(directory).sort();
  } catch (error) {
    return {
      entries,
      problems: [
        `review evidence path is unreadable or is not a directory: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    if (pathIsSymlink(filePath)) {
      problems.push(`ignoring symlinked review evidence ${file}`);
      continue;
    }
    try {
      const evidence = parsePrReviewEvidence(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
      if (file !== `${evidence.digest}.json`) {
        problems.push(`ignoring review evidence ${file}: filename does not match its digest`);
        continue;
      }
      entries.push({ evidence, path: filePath, file });
    } catch (error) {
      problems.push(
        `ignoring malformed review evidence ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { entries, problems };
}

function newestFirst(
  left: { evidence: PrReviewEvidence; path: string },
  right: { evidence: PrReviewEvidence; path: string },
): number {
  const time = Date.parse(right.evidence.reviewedAt) - Date.parse(left.evidence.reviewedAt);
  if (time !== 0) return time;
  return right.evidence.digest.localeCompare(left.evidence.digest);
}

export function assessPrReviewEvidence(
  primaryRoot: string,
  input: {
    repository: string;
    headOid: string;
    mergeBaseOid?: string;
    linkedIssueNumbers: number[];
  },
): PrReviewEvidenceAssessment {
  const { entries, problems } = readEvidence(primaryRoot);
  const repositoryEntries = entries.filter(
    (entry) => entry.evidence.repository === input.repository,
  );
  const head = input.headOid.toLowerCase();
  const mergeBase = input.mergeBaseOid?.toLowerCase();
  const exact = mergeBase
    ? repositoryEntries
        .filter(
          (entry) => entry.evidence.headOid === head && entry.evidence.mergeBaseOid === mergeBase,
        )
        .sort(newestFirst)
    : [];
  if (exact.length > 0) {
    const match = exact[0]!;
    if (
      input.linkedIssueNumbers.length === 1 &&
      input.linkedIssueNumbers[0] === match.evidence.specIssue
    ) {
      return {
        status: "fresh",
        problems,
        evidencePath: match.path,
        evidence: match.evidence,
      };
    }
    return {
      status: "stale",
      problems: [
        ...problems,
        input.linkedIssueNumbers.length > 0
          ? `review evidence is for issue #${match.evidence.specIssue}, but the PR links issue(s) ${input.linkedIssueNumbers.map((issue) => `#${issue}`).join(", ")}`
          : `review evidence is for issue #${match.evidence.specIssue}, but the PR does not link a spec issue`,
      ],
      evidencePath: match.path,
      evidence: match.evidence,
    };
  }

  const sameHead = repositoryEntries
    .filter((entry) => entry.evidence.headOid === head)
    .sort(newestFirst);
  if (!mergeBase) {
    if (sameHead.length > 0) {
      const match = sameHead[0]!;
      return {
        status: "stale",
        problems: [
          ...problems,
          "current PR merge-base could not be determined locally; review evidence freshness cannot be proven",
        ],
        evidencePath: match.path,
        evidence: match.evidence,
      };
    }
    return {
      status: "missing",
      problems: [
        ...problems,
        "current PR merge-base could not be determined locally; review evidence freshness cannot be proven",
      ],
    };
  }
  if (sameHead.length > 0) {
    const match = sameHead[0]!;
    return {
      status: "stale",
      problems: [
        ...problems,
        `review evidence merge-base ${match.evidence.mergeBaseOid} does not match current merge-base ${mergeBase}`,
      ],
      evidencePath: match.path,
      evidence: match.evidence,
    };
  }

  const linked = repositoryEntries
    .filter((entry) => input.linkedIssueNumbers.includes(entry.evidence.specIssue))
    .sort(newestFirst);
  if (linked.length > 0) {
    const match = linked[0]!;
    return {
      status: "stale",
      problems: [
        ...problems,
        `review evidence head ${match.evidence.headOid} does not match current PR head ${head}`,
      ],
      evidencePath: match.path,
      evidence: match.evidence,
    };
  }
  return {
    status: "missing",
    problems: [...problems, "no review evidence matches the current PR head and merge-base"],
  };
}
