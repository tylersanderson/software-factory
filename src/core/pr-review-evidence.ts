import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { FactoryError } from "./errors.js";
import { ensureNoSymlinkPath, normalizeRelative } from "./fs-safety.js";
import { isRecord } from "./json-util.js";
import { isCommitOid } from "./oid.js";
import { writeFileAtomicBuffer } from "./worktree-state.js";

export interface PrReviewFindingCounts {
  standards: number;
  spec: number;
}

export interface PrReviewSeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export type PrReviewKind = "feature" | "integration";

export interface PrReviewIntegrationEvidence {
  firstParentOid: string;
  upstreamOid: string;
  featureHeadOid: string;
  featureMergeBaseOid: string;
}

export interface PrReviewEvidence {
  schemaVersion: 1 | 2 | 3;
  type: "sfactory.pr-review-evidence";
  repository: string;
  specIssue: number;
  mergeBaseOid: string;
  headOid: string;
  reviewKind?: PrReviewKind;
  integration?: PrReviewIntegrationEvidence;
  severityCounts?: PrReviewSeverityCounts;
  findingCounts: PrReviewFindingCounts;
  skill: string;
  packageVersion: string;
  reviewedAt: string;
  digest: string;
}

export type PrReviewEvidenceStatus = "missing" | "fresh" | "stale";
export type PrReviewIntegrationEvidenceStatus = PrReviewEvidenceStatus | "not-required";

export interface PrReviewEvidenceScopeAssessment {
  status: PrReviewEvidenceStatus;
  problems: string[];
  evidencePath?: string;
  evidence?: PrReviewEvidence;
}

export interface PrReviewIntegrationEvidenceAssessment {
  required: boolean;
  status: PrReviewIntegrationEvidenceStatus;
  problems: string[];
  evidencePath?: string;
  evidence?: PrReviewEvidence;
}

export interface PrReviewEvidenceAssessment {
  status: PrReviewEvidenceStatus;
  problems: string[];
  evidencePath?: string;
  evidence?: PrReviewEvidence;
  feature: PrReviewEvidenceScopeAssessment;
  integration: PrReviewIntegrationEvidenceAssessment;
}

export interface PrReviewEvidenceAssessmentInput {
  repository: string;
  headOid: string;
  mergeBaseOid?: string;
  baseRefOid?: string;
  linkedIssueNumbers: number[];
  commitParents?: (headOid: string) => readonly string[] | undefined;
  isAncestor?: (ancestorOid: string, descendantOid: string) => boolean | undefined;
}

function canonicalEvidencePayload(evidence: Omit<PrReviewEvidence, "digest">): string {
  const payload: Record<string, unknown> = {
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
  };
  if (evidence.schemaVersion >= 2) payload.reviewKind = evidence.reviewKind;
  if (evidence.schemaVersion === 3 && !evidence.severityCounts) {
    throw new FactoryError(
      "INVALID_INPUT",
      "schemaVersion 3 review evidence requires severityCounts",
    );
  }
  if (evidence.severityCounts) {
    payload.severityCounts = {
      critical: evidence.severityCounts.critical,
      high: evidence.severityCounts.high,
      medium: evidence.severityCounts.medium,
      low: evidence.severityCounts.low,
    };
  }
  if (evidence.integration) {
    payload.integration = {
      firstParentOid: evidence.integration.firstParentOid.toLowerCase(),
      upstreamOid: evidence.integration.upstreamOid.toLowerCase(),
      featureHeadOid: evidence.integration.featureHeadOid.toLowerCase(),
      featureMergeBaseOid: evidence.integration.featureMergeBaseOid.toLowerCase(),
    };
  }
  return JSON.stringify(payload);
}

export function prReviewEvidenceDigest(evidence: Omit<PrReviewEvidence, "digest">): string {
  return createHash("sha256").update(canonicalEvidencePayload(evidence)).digest("hex");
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

function validReviewKind(value: unknown): value is PrReviewKind {
  return value === "feature" || value === "integration";
}

function prReviewEvidenceKind(evidence: PrReviewEvidence): PrReviewKind {
  return evidence.schemaVersion === 1 ? "feature" : (evidence.reviewKind ?? "feature");
}

function parseSeverityCounts(value: unknown): PrReviewSeverityCounts {
  if (
    !isRecord(value) ||
    !validCount(value.critical) ||
    !validCount(value.high) ||
    !validCount(value.medium) ||
    !validCount(value.low)
  ) {
    throw new FactoryError("INVALID_INPUT", "review evidence severity counts are invalid");
  }
  return {
    critical: value.critical,
    high: value.high,
    medium: value.medium,
    low: value.low,
  };
}

function severityCountsTotal(counts: PrReviewSeverityCounts): number {
  return counts.critical + counts.high + counts.medium + counts.low;
}

function parseIntegrationEvidence(value: unknown): PrReviewIntegrationEvidence {
  if (!isRecord(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "integration review evidence requires first-parent/upstream commit IDs",
    );
  }
  if (
    !isCommitOid(value.firstParentOid) ||
    !isCommitOid(value.upstreamOid) ||
    !isCommitOid(value.featureHeadOid) ||
    !isCommitOid(value.featureMergeBaseOid)
  ) {
    throw new FactoryError("INVALID_INPUT", "integration review commit IDs are invalid");
  }
  return {
    firstParentOid: value.firstParentOid.toLowerCase(),
    upstreamOid: value.upstreamOid.toLowerCase(),
    featureHeadOid: value.featureHeadOid.toLowerCase(),
    featureMergeBaseOid: value.featureMergeBaseOid.toLowerCase(),
  };
}

export function parsePrReviewEvidence(value: unknown): PrReviewEvidence {
  if (!isRecord(value)) {
    throw new FactoryError("INVALID_INPUT", "review evidence must be an object");
  }
  if (value.schemaVersion !== 1 && value.schemaVersion !== 2 && value.schemaVersion !== 3) {
    throw new FactoryError("INVALID_INPUT", "review evidence schemaVersion must be 1, 2, or 3");
  }
  const schemaVersion = value.schemaVersion;
  if (schemaVersion === 1 && (value.reviewKind !== undefined || value.integration !== undefined)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "schemaVersion 1 records cannot include reviewKind or integration fields",
    );
  }
  if (schemaVersion !== 3 && value.severityCounts !== undefined) {
    throw new FactoryError(
      "INVALID_INPUT",
      "schemaVersion 1 or 2 records cannot include severityCounts",
    );
  }
  if (schemaVersion >= 2 && !validReviewKind(value.reviewKind)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "schemaVersion 2 or 3 review evidence reviewKind must be feature or integration",
    );
  }
  if (schemaVersion >= 2 && value.reviewKind === "feature" && value.integration !== undefined) {
    throw new FactoryError(
      "INVALID_INPUT",
      "feature review evidence must not include integration scope fields",
    );
  }
  if (schemaVersion >= 2 && value.reviewKind === "integration" && value.integration === undefined) {
    throw new FactoryError(
      "INVALID_INPUT",
      "integration review evidence requires first-parent/upstream commit IDs",
    );
  }
  if (schemaVersion === 3 && value.severityCounts === undefined) {
    throw new FactoryError(
      "INVALID_INPUT",
      "schemaVersion 3 review evidence requires severityCounts",
    );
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
  if (!isCommitOid(value.mergeBaseOid) || !isCommitOid(value.headOid)) {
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
  const integration =
    schemaVersion >= 2 && value.reviewKind === "integration"
      ? parseIntegrationEvidence(value.integration)
      : undefined;
  const severityCounts =
    schemaVersion === 3 ? parseSeverityCounts(value.severityCounts) : undefined;
  if (
    severityCounts &&
    severityCountsTotal(severityCounts) !== value.findingCounts.standards + value.findingCounts.spec
  ) {
    throw new FactoryError(
      "INVALID_INPUT",
      "review evidence severity counts must sum to the total finding counts",
    );
  }
  const evidence: PrReviewEvidence = {
    schemaVersion,
    type: "sfactory.pr-review-evidence",
    repository: value.repository,
    specIssue: Number(value.specIssue),
    mergeBaseOid: value.mergeBaseOid.toLowerCase(),
    headOid: value.headOid.toLowerCase(),
    ...(schemaVersion >= 2 ? { reviewKind: value.reviewKind as PrReviewKind } : {}),
    ...(integration ? { integration } : {}),
    ...(severityCounts ? { severityCounts } : {}),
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

export interface WritePrReviewEvidenceInput {
  repository: string;
  specIssue: number;
  mergeBaseOid: string;
  headOid: string;
  reviewKind?: PrReviewKind;
  integration?: PrReviewIntegrationEvidence;
  severityCounts: PrReviewSeverityCounts;
  findingCounts: PrReviewFindingCounts;
  skill: string;
  packageVersion: string;
  reviewedAt?: string;
}

export function writePrReviewEvidence(
  primaryRoot: string,
  input: WritePrReviewEvidenceInput,
): { evidence: PrReviewEvidence; path: string } {
  const reviewKind = input.reviewKind ?? "feature";
  const base = {
    schemaVersion: 3 as const,
    type: "sfactory.pr-review-evidence" as const,
    repository: input.repository,
    specIssue: input.specIssue,
    mergeBaseOid: input.mergeBaseOid.toLowerCase(),
    headOid: input.headOid.toLowerCase(),
    reviewKind,
    ...(input.integration
      ? {
          integration: {
            firstParentOid: input.integration.firstParentOid.toLowerCase(),
            upstreamOid: input.integration.upstreamOid.toLowerCase(),
            featureHeadOid: input.integration.featureHeadOid.toLowerCase(),
            featureMergeBaseOid: input.integration.featureMergeBaseOid.toLowerCase(),
          },
        }
      : {}),
    severityCounts: {
      critical: input.severityCounts.critical,
      high: input.severityCounts.high,
      medium: input.severityCounts.medium,
      low: input.severityCounts.low,
    },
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

interface EvidenceEntry {
  evidence: PrReviewEvidence;
  path: string;
  file: string;
}

function readEvidence(primaryRoot: string): {
  entries: EvidenceEntry[];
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
  const entries: EvidenceEntry[] = [];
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

function newestFirst(left: EvidenceEntry, right: EvidenceEntry): number {
  const time = Date.parse(right.evidence.reviewedAt) - Date.parse(left.evidence.reviewedAt);
  if (time !== 0) return time;
  return right.evidence.digest.localeCompare(left.evidence.digest);
}

function scope(
  status: PrReviewEvidenceStatus,
  problems: string[],
  entry?: EvidenceEntry,
): PrReviewEvidenceScopeAssessment {
  return {
    status,
    problems,
    ...(entry ? { evidencePath: entry.path, evidence: entry.evidence } : {}),
  };
}

function linkProblem(evidence: PrReviewEvidence, linkedIssueNumbers: number[]): string | undefined {
  if (linkedIssueNumbers.length === 1 && linkedIssueNumbers[0] === evidence.specIssue) {
    return undefined;
  }
  return linkedIssueNumbers.length > 0
    ? `review evidence is for issue #${evidence.specIssue}, but the PR links issue(s) ${linkedIssueNumbers.map((issue) => `#${issue}`).join(", ")}`
    : `review evidence is for issue #${evidence.specIssue}, but the PR does not link a spec issue`;
}

function matchingRepository(entries: EvidenceEntry[], repository: string, kind?: PrReviewKind) {
  return entries.filter(
    (entry) =>
      entry.evidence.repository === repository &&
      (kind === undefined || prReviewEvidenceKind(entry.evidence) === kind),
  );
}

function assessExactEvidence(
  entries: EvidenceEntry[],
  input: PrReviewEvidenceAssessmentInput,
  kind: PrReviewKind,
): PrReviewEvidenceScopeAssessment {
  const repositoryEntries = matchingRepository(entries, input.repository, kind);
  const integration = kind === "integration";
  const evidenceLabel = integration ? "integration review evidence" : "review evidence";
  const freshnessLabel = integration ? "integration review freshness" : "review evidence freshness";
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
    const problems = [
      linkProblem(match.evidence, input.linkedIssueNumbers),
      integration ? integrationStructureProblem(match.evidence, input) : undefined,
    ].filter((problem): problem is string => typeof problem === "string");
    return problems.length > 0 ? scope("stale", problems, match) : scope("fresh", [], match);
  }

  const sameHead = repositoryEntries
    .filter((entry) => entry.evidence.headOid === head)
    .sort(newestFirst);
  if (!mergeBase) {
    if (sameHead.length > 0) {
      return scope(
        "stale",
        [
          `current PR merge-base could not be determined locally; ${freshnessLabel} cannot be proven`,
        ],
        sameHead[0],
      );
    }
    return scope("missing", [
      `current PR merge-base could not be determined locally; ${freshnessLabel} cannot be proven`,
    ]);
  }
  if (sameHead.length > 0) {
    const match = sameHead[0]!;
    return scope(
      "stale",
      [
        `${evidenceLabel} merge-base ${match.evidence.mergeBaseOid} does not match current merge-base ${mergeBase}`,
      ],
      match,
    );
  }

  const linked = repositoryEntries
    .filter((entry) => input.linkedIssueNumbers.includes(entry.evidence.specIssue))
    .sort(newestFirst);
  if (linked.length > 0) {
    const match = linked[0]!;
    return scope(
      "stale",
      [`${evidenceLabel} head ${match.evidence.headOid} does not match current PR head ${head}`],
      match,
    );
  }
  return scope("missing", [
    integration
      ? "no integration review evidence matches the current PR head and merge-base"
      : "no review evidence matches the current PR head and merge-base",
  ]);
}

function safeCommitParents(
  input: PrReviewEvidenceAssessmentInput,
  headOid: string,
): string[] | undefined {
  if (!input.commitParents) return undefined;
  try {
    const parents = input.commitParents(headOid.toLowerCase());
    if (!parents) return undefined;
    const normalized = parents.map((parent) => parent.toLowerCase());
    return normalized.every((parent) => isCommitOid(parent)) ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function safeIsAncestor(
  input: PrReviewEvidenceAssessmentInput,
  ancestorOid: string,
  descendantOid: string,
): boolean | undefined {
  if (!input.isAncestor) return undefined;
  try {
    return input.isAncestor(ancestorOid.toLowerCase(), descendantOid.toLowerCase());
  } catch {
    return undefined;
  }
}

function integrationMergeContext(
  input: PrReviewEvidenceAssessmentInput,
): { required: false } | { required: true; firstParentOid: string; upstreamOid: string } {
  const parents = safeCommitParents(input, input.headOid);
  if (!parents || parents.length !== 2 || !input.baseRefOid) return { required: false };
  const upstreamOid = parents[1]!;
  if (safeIsAncestor(input, upstreamOid, input.baseRefOid) !== true) return { required: false };
  return { required: true, firstParentOid: parents[0]!, upstreamOid };
}

function integrationStructureProblem(
  evidence: PrReviewEvidence,
  input: PrReviewEvidenceAssessmentInput,
): string | undefined {
  const integration = evidence.integration;
  if (!integration) return "integration review evidence is missing its integration commit tuple";
  const parents = safeCommitParents(input, evidence.headOid);
  if (!parents) {
    return `integration merge commit ${evidence.headOid} parentage could not be proven locally`;
  }
  if (parents.length !== 2) {
    return `integration review supports exactly two-parent integration merges; commit ${evidence.headOid} has ${parents.length} parent(s)`;
  }
  if (parents[0] !== integration.firstParentOid) {
    return `integration evidence first parent ${integration.firstParentOid} does not match merge commit first parent ${parents[0]}`;
  }
  if (parents[1] !== integration.upstreamOid) {
    return `integration evidence upstream commit ${integration.upstreamOid} does not match merge commit second parent ${parents[1]}`;
  }
  if (evidence.mergeBaseOid !== integration.upstreamOid) {
    return `integration evidence merge-base ${evidence.mergeBaseOid} does not match incorporated upstream commit ${integration.upstreamOid}`;
  }
  if (!input.baseRefOid) {
    return "current PR base commit is unavailable; integration upstream ancestry cannot be proven";
  }
  const ancestor = safeIsAncestor(input, integration.upstreamOid, input.baseRefOid);
  if (ancestor !== true) {
    return ancestor === false
      ? `integration upstream commit ${integration.upstreamOid} is not an ancestor of the current PR base ${input.baseRefOid}`
      : `integration upstream ancestry for ${integration.upstreamOid} could not be proven locally`;
  }
  return undefined;
}

function assessFeatureFoundation(
  entries: EvidenceEntry[],
  input: PrReviewEvidenceAssessmentInput,
  firstParentOid: string,
  specIssue: number | undefined,
  pinnedFeature?: { headOid: string; mergeBaseOid: string },
): PrReviewEvidenceScopeAssessment {
  const repositoryEntries = matchingRepository(entries, input.repository).filter(
    (entry) => specIssue === undefined || entry.evidence.specIssue === specIssue,
  );
  const visited = new Set<string>();
  let currentHead = firstParentOid.toLowerCase();
  let pinned = pinnedFeature;
  for (let depth = 0; depth < 100; depth += 1) {
    if (visited.has(currentHead)) {
      return scope("stale", [
        `integration evidence chain contains a commit cycle at ${currentHead}`,
      ]);
    }
    visited.add(currentHead);

    const featureEntries = repositoryEntries
      .filter(
        (entry) =>
          prReviewEvidenceKind(entry.evidence) === "feature" &&
          entry.evidence.headOid === currentHead,
      )
      .sort(newestFirst);
    if (pinned && currentHead === pinned.headOid) {
      const pinnedMergeBase = pinned.mergeBaseOid;
      const exactFeature = featureEntries.find(
        (entry) => entry.evidence.mergeBaseOid === pinnedMergeBase,
      );
      if (exactFeature) return scope("fresh", [], exactFeature);
      if (featureEntries.length > 0) {
        const match = featureEntries[0]!;
        return scope(
          "stale",
          [
            `pinned feature review merge-base ${match.evidence.mergeBaseOid} does not match integration chain fixed point ${pinned.mergeBaseOid}`,
          ],
          match,
        );
      }
      return scope("missing", [
        `pinned feature review evidence is missing for head ${pinned.headOid} and merge-base ${pinned.mergeBaseOid}`,
      ]);
    }
    if (!pinned && featureEntries.length > 0) {
      return scope("fresh", [], featureEntries[0]);
    }

    const integration = repositoryEntries
      .filter(
        (entry) =>
          prReviewEvidenceKind(entry.evidence) === "integration" &&
          entry.evidence.headOid === currentHead,
      )
      .sort(newestFirst);
    if (integration.length === 0) break;
    const match = integration[0]!;
    const structuralProblem = integrationStructureProblem(match.evidence, input);
    if (structuralProblem) return scope("stale", [structuralProblem], match);
    const recordPinned = {
      headOid: match.evidence.integration!.featureHeadOid,
      mergeBaseOid: match.evidence.integration!.featureMergeBaseOid,
    };
    if (
      pinned &&
      (pinned.headOid !== recordPinned.headOid || pinned.mergeBaseOid !== recordPinned.mergeBaseOid)
    ) {
      return scope(
        "stale",
        [
          `integration evidence chain pins inconsistent feature review commits (${pinned.headOid}/${pinned.mergeBaseOid} versus ${recordPinned.headOid}/${recordPinned.mergeBaseOid})`,
        ],
        match,
      );
    }
    pinned ??= recordPinned;
    currentHead = match.evidence.integration!.firstParentOid;
  }

  if (pinned) {
    return scope("missing", [
      `integration evidence chain does not reach pinned feature review head ${pinned.headOid} and merge-base ${pinned.mergeBaseOid}`,
    ]);
  }
  const related = repositoryEntries
    .filter((entry) => prReviewEvidenceKind(entry.evidence) === "feature")
    .sort(newestFirst);
  if (related.length > 0) {
    const match = related[0]!;
    return scope(
      "stale",
      [
        `feature review evidence chain does not cover required pre-integration head ${firstParentOid}; nearest evidence is for head ${match.evidence.headOid}`,
      ],
      match,
    );
  }
  return scope("missing", [
    `no feature review evidence covers the pre-integration head chain starting at ${firstParentOid}`,
  ]);
}

function uniqueProblems(problems: string[]): string[] {
  return [...new Set(problems)];
}

function integrationAssessment(
  required: boolean,
  scopeAssessment: PrReviewEvidenceScopeAssessment | undefined,
): PrReviewIntegrationEvidenceAssessment {
  if (!required) {
    return { required: false, status: "not-required", problems: [] };
  }
  return {
    required: true,
    status: scopeAssessment?.status ?? "missing",
    problems: scopeAssessment?.problems ?? [
      "integration review evidence assessment is unavailable",
    ],
    ...(scopeAssessment?.evidencePath ? { evidencePath: scopeAssessment.evidencePath } : {}),
    ...(scopeAssessment?.evidence ? { evidence: scopeAssessment.evidence } : {}),
  };
}

export function assessPrReviewEvidence(
  primaryRoot: string,
  input: PrReviewEvidenceAssessmentInput,
): PrReviewEvidenceAssessment {
  const { entries, problems: readProblems } = readEvidence(primaryRoot);
  const mergeContext = integrationMergeContext(input);

  if (!mergeContext.required) {
    const feature = assessExactEvidence(entries, input, "feature");
    const integration = integrationAssessment(false, undefined);
    return {
      status: feature.status,
      problems: uniqueProblems([...readProblems, ...feature.problems]),
      ...(feature.evidencePath ? { evidencePath: feature.evidencePath } : {}),
      ...(feature.evidence ? { evidence: feature.evidence } : {}),
      feature,
      integration,
    };
  }

  const directFeature = assessExactEvidence(entries, input, "feature");
  if (directFeature.status === "fresh") {
    const integration = integrationAssessment(false, undefined);
    return {
      status: "fresh",
      problems: uniqueProblems([...readProblems, ...directFeature.problems]),
      ...(directFeature.evidencePath ? { evidencePath: directFeature.evidencePath } : {}),
      ...(directFeature.evidence ? { evidence: directFeature.evidence } : {}),
      feature: directFeature,
      integration,
    };
  }

  const mergeBase = input.mergeBaseOid?.toLowerCase();
  const exactIntegrationCandidates = mergeBase
    ? matchingRepository(entries, input.repository, "integration")
        .filter(
          (entry) =>
            entry.evidence.headOid === input.headOid.toLowerCase() &&
            entry.evidence.mergeBaseOid === mergeBase,
        )
        .sort(newestFirst)
    : [];
  const chainSpecIssue =
    input.linkedIssueNumbers.length === 1
      ? input.linkedIssueNumbers[0]
      : exactIntegrationCandidates[0]?.evidence.specIssue;
  const integrationScope = assessExactEvidence(entries, input, "integration");
  const exactIntegration = exactIntegrationCandidates[0]?.evidence.integration;
  const feature = assessFeatureFoundation(
    entries,
    input,
    mergeContext.firstParentOid,
    chainSpecIssue,
    exactIntegration
      ? {
          headOid: exactIntegration.featureHeadOid,
          mergeBaseOid: exactIntegration.featureMergeBaseOid,
        }
      : undefined,
  );
  const integration = integrationAssessment(true, integrationScope);
  const status: PrReviewEvidenceStatus =
    feature.status === "fresh" && integration.status === "fresh"
      ? "fresh"
      : feature.status === "stale" || integration.status === "stale"
        ? "stale"
        : "missing";
  const primaryEvidence = integration.evidence ? integration : feature;
  return {
    status,
    problems: uniqueProblems([...readProblems, ...feature.problems, ...integration.problems]),
    ...(primaryEvidence.evidencePath ? { evidencePath: primaryEvidence.evidencePath } : {}),
    ...(primaryEvidence.evidence ? { evidence: primaryEvidence.evidence } : {}),
    feature,
    integration,
  };
}

export interface PrReviewSeveritySummary {
  severityCounts: PrReviewSeverityCounts;
  blockingFindings: number;
}

export function prReviewSeveritySummary(
  assessment: Pick<PrReviewEvidenceAssessment, "feature" | "integration">,
): PrReviewSeveritySummary | undefined {
  const totals: PrReviewSeverityCounts = { critical: 0, high: 0, medium: 0, low: 0 };
  let seen = false;
  const scopes: Array<{
    status: PrReviewEvidenceStatus | "not-required";
    evidence?: PrReviewEvidence;
  }> = [assessment.feature];
  if (assessment.integration.required) scopes.push(assessment.integration);
  for (const scopeAssessment of scopes) {
    const evidence = scopeAssessment.evidence;
    if (scopeAssessment.status !== "fresh") continue;
    if (evidence?.schemaVersion !== 3 || !evidence.severityCounts) continue;
    seen = true;
    totals.critical += evidence.severityCounts.critical;
    totals.high += evidence.severityCounts.high;
    totals.medium += evidence.severityCounts.medium;
    totals.low += evidence.severityCounts.low;
  }
  if (!seen) return undefined;
  return { severityCounts: totals, blockingFindings: totals.critical + totals.high };
}
