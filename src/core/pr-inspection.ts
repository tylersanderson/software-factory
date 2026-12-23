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
import { githubRepoTarget } from "./github.js";
import { buildPrCleanupGuidance, type PrCleanupGuidance } from "./pr-cleanup-guidance.js";
import {
  fetchPrMetadata,
  prMetadataPaths,
  type PrChangedFile,
  type PrMetadata,
} from "./pr-metadata.js";
import { findMatchingPrApproval, type PrExceptionKind } from "./pr-approvals.js";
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
  };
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
  const risk = assessRiskPaths(paths, config.risk.paths);
  const executionSensitive = assessExecutionSensitivePaths(paths);
  const cleanupGuidance = buildPrCleanupGuidance(primaryRoot, metadata);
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
