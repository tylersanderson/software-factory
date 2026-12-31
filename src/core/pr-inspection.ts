import type { FactoryConfig } from "./config.js";
import {
  classifyControlPlanePaths,
  findControlPlanePaths,
  type ControlPlaneCategory,
} from "./control-plane.js";
import {
  assessExecutionSensitivePaths,
  type ExecutionSensitiveMatch,
} from "./execution-sensitive.js";
import { runGit } from "./git.js";
import { isCommitOid } from "./oid.js";
import { githubRepoTarget } from "./github.js";
import { buildPrCleanupGuidance, type PrCleanupGuidance } from "./pr-cleanup-guidance.js";
import {
  fetchPrMetadata,
  prMetadataPaths,
  type PrChangedFile,
  type PrMetadata,
} from "./pr-metadata.js";
import { findMatchingPrApproval, type PrExceptionKind } from "./pr-approvals.js";
import { findMatchingPrEscalation } from "./pr-escalations.js";
import {
  assessPrReviewEvidence,
  prReviewSeveritySummary,
  type PrReviewEvidence,
  type PrReviewEvidenceScopeAssessment,
  type PrReviewEvidenceStatus,
  type PrReviewIntegrationEvidenceAssessment,
  type PrReviewSeveritySummary,
} from "./pr-review-evidence.js";
import { assessRiskPaths, type RiskAssessment } from "./risk.js";
import { isTrustedPrAuthor } from "./trust.js";

export interface PrInspection {
  number: number;
  title: string;
  authorLogin?: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  baseRefOid: string;
  merged: boolean;
  mergedAt?: string;
  cleanupGuidance?: PrCleanupGuidance;
  changedFiles?: number;
  files: PrChangedFile[];
  filesIncomplete: boolean;
  trust: {
    checkoutPolicy: FactoryConfig["worktree"]["prCheckout"];
    authorTrusted: boolean;
    listedAuthorTrusted: boolean;
    requiresHostExecutionApproval: boolean;
    requiresUntrustedException: boolean;
  };
  controlPlane: {
    paths: string[];
    categories: Record<ControlPlaneCategory, string[]>;
    requiresException: boolean;
  };
  risk: RiskAssessment & {
    executionSensitive: ExecutionSensitiveMatch[];
    effectiveHighRisk: boolean;
  };
  approval: {
    requiredExceptions: PrExceptionKind[];
    approved: boolean;
    artifactPath?: string;
    headBaseMismatch?: boolean;
    problems: string[];
    escalation: {
      matched: boolean;
      recordPath?: string;
      headBaseMismatch?: boolean;
      problems: string[];
    };
  };
  review: {
    required: boolean;
    status: PrReviewEvidenceStatus;
    warning: boolean;
    mergeBaseOid?: string;
    evidencePath?: string;
    evidence?: PrReviewEvidence;
    severitySummary?: PrReviewSeveritySummary;
    feature: PrReviewEvidenceScopeAssessment;
    integration: PrReviewIntegrationEvidenceAssessment;
    problems: string[];
  };
}

function linkedIssueNumbers(body: string | undefined): number[] {
  if (!body) return [];
  const issues = new Set<number>();
  const pattern =
    /\b(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\s*:?\s+#(\d+)\b/gi;
  for (const match of body.matchAll(pattern)) issues.add(Number(match[1]));
  return [...issues].sort((left, right) => left - right);
}

function currentMergeBaseOid(primaryRoot: string, metadata: PrMetadata): string | undefined {
  const result = runGit(primaryRoot, ["merge-base", metadata.baseRefOid, metadata.headRefOid], {
    allowFailure: true,
  });
  const oid = result.stdout.trim().toLowerCase();
  return result.ok && isCommitOid(oid) ? oid : undefined;
}

function commitParents(primaryRoot: string, headOid: string): string[] | undefined {
  const result = runGit(primaryRoot, ["show", "-s", "--format=%P", headOid], {
    allowFailure: true,
  });
  if (!result.ok) return undefined;
  const parents = result.stdout
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((parent) => parent.toLowerCase());
  return parents.length > 0 && parents.every((parent) => isCommitOid(parent)) ? parents : undefined;
}

function commitIsAncestor(
  primaryRoot: string,
  ancestorOid: string,
  descendantOid: string,
): boolean | undefined {
  const result = runGit(primaryRoot, ["merge-base", "--is-ancestor", ancestorOid, descendantOid], {
    allowFailure: true,
  });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  return undefined;
}

function authorTrusted(config: FactoryConfig, metadata: PrMetadata): boolean {
  if (config.worktree.prCheckout === "any-author") return true;
  return isTrustedPrAuthor(config, metadata.authorLogin);
}

export function inspectPrMetadata(
  primaryRoot: string,
  metadata: PrMetadata,
  config: FactoryConfig,
): PrInspection {
  const paths = prMetadataPaths(metadata);
  const controlPlanePaths = findControlPlanePaths(paths);
  const controlPlaneCategories = classifyControlPlanePaths(paths);
  const trusted = authorTrusted(config, metadata);
  const listedAuthorTrusted = isTrustedPrAuthor(config, metadata.authorLogin);
  const requiresHostExecutionApproval =
    config.security.prExecutionMode === "host" &&
    config.worktree.prCheckout === "any-author" &&
    !listedAuthorTrusted;
  const requiresUntrustedException =
    (config.worktree.prCheckout !== "never" && !trusted) || requiresHostExecutionApproval;
  const requiresControlPlaneException = metadata.filesIncomplete || controlPlanePaths.length > 0;
  const requiredExceptions: PrExceptionKind[] = [];
  if (requiresUntrustedException) requiredExceptions.push("untrusted");
  if (requiresControlPlaneException) requiredExceptions.push("control-plane");
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  const approvalMatch = repository
    ? findMatchingPrApproval(primaryRoot, {
        repository,
        prNumber: metadata.number,
        headRefOid: metadata.headRefOid,
        baseRefOid: metadata.baseRefOid,
        exceptionKinds: requiredExceptions,
      })
    : { approved: false, problems: ["repository remote could not be resolved safely"] };
  const escalationMatch =
    repository && requiredExceptions.length > 0
      ? findMatchingPrEscalation(primaryRoot, {
          repository,
          prNumber: metadata.number,
          headRefOid: metadata.headRefOid,
          baseRefOid: metadata.baseRefOid,
          exceptionKinds: requiredExceptions,
        })
      : {
          matched: false,
          problems:
            requiredExceptions.length > 0 ? ["repository remote could not be resolved safely"] : [],
        };
  const risk = assessRiskPaths(paths, config.risk.paths);
  const executionSensitive = assessExecutionSensitivePaths(paths);
  const cleanupGuidance = buildPrCleanupGuidance(primaryRoot, metadata);
  const mergeBaseOid = currentMergeBaseOid(primaryRoot, metadata);
  const reviewAssessment = repository
    ? assessPrReviewEvidence(primaryRoot, {
        repository,
        headOid: metadata.headRefOid,
        ...(mergeBaseOid ? { mergeBaseOid } : {}),
        linkedIssueNumbers: linkedIssueNumbers(metadata.body),
        baseRefOid: metadata.baseRefOid,
        commitParents: (headOid) => commitParents(primaryRoot, headOid),
        isAncestor: (ancestorOid, descendantOid) =>
          commitIsAncestor(primaryRoot, ancestorOid, descendantOid),
      })
    : {
        status: "missing" as const,
        problems: ["repository remote could not be resolved safely"],
        feature: {
          status: "missing" as const,
          problems: ["repository remote could not be resolved safely"],
        },
        integration: {
          required: false,
          status: "not-required" as const,
          problems: [],
        },
      };
  return {
    number: metadata.number,
    title: metadata.title,
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
    headRefName: metadata.headRefName,
    headRefOid: metadata.headRefOid,
    baseRefName: metadata.baseRefName,
    baseRefOid: metadata.baseRefOid,
    merged: metadata.merged,
    ...(metadata.mergedAt ? { mergedAt: metadata.mergedAt } : {}),
    ...(cleanupGuidance ? { cleanupGuidance } : {}),
    ...(metadata.changedFiles !== undefined ? { changedFiles: metadata.changedFiles } : {}),
    files: metadata.files,
    filesIncomplete: metadata.filesIncomplete,
    trust: {
      checkoutPolicy: config.worktree.prCheckout,
      authorTrusted: trusted,
      listedAuthorTrusted,
      requiresHostExecutionApproval,
      requiresUntrustedException,
    },
    controlPlane: {
      paths: controlPlanePaths,
      categories: controlPlaneCategories,
      requiresException: requiresControlPlaneException,
    },
    risk: {
      ...risk,
      executionSensitive,
      effectiveHighRisk: risk.highRisk || executionSensitive.length > 0,
    },
    approval: {
      requiredExceptions,
      approved: requiredExceptions.length === 0 || approvalMatch.approved,
      ...(approvalMatch.artifactPath ? { artifactPath: approvalMatch.artifactPath } : {}),
      ...(approvalMatch.headBaseMismatch ? { headBaseMismatch: true } : {}),
      problems: requiredExceptions.length === 0 ? [] : approvalMatch.problems,
      escalation: {
        matched: requiredExceptions.length === 0 ? true : escalationMatch.matched,
        ...(escalationMatch.recordPath ? { recordPath: escalationMatch.recordPath } : {}),
        ...(escalationMatch.headBaseMismatch ? { headBaseMismatch: true } : {}),
        problems: requiredExceptions.length === 0 ? [] : escalationMatch.problems,
      },
    },
    review: {
      required: config.review.required,
      status: reviewAssessment.status,
      warning: config.review.required && reviewAssessment.status !== "fresh",
      ...(mergeBaseOid ? { mergeBaseOid } : {}),
      ...(reviewAssessment.evidencePath ? { evidencePath: reviewAssessment.evidencePath } : {}),
      ...(reviewAssessment.evidence ? { evidence: reviewAssessment.evidence } : {}),
      ...(prReviewSeveritySummary(reviewAssessment)
        ? { severitySummary: prReviewSeveritySummary(reviewAssessment) }
        : {}),
      feature: reviewAssessment.feature,
      integration: reviewAssessment.integration,
      problems: reviewAssessment.problems,
    },
  };
}

export function inspectPr(
  primaryRoot: string,
  prNumber: number,
  config: FactoryConfig,
): PrInspection {
  return inspectPrMetadata(
    primaryRoot,
    fetchPrMetadata(primaryRoot, prNumber, config.provider.remote),
    config,
  );
}
