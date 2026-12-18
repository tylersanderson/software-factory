import type { FactoryConfig } from "./config.js";
import { findControlPlanePaths } from "./control-plane.js";
import {
  assessExecutionSensitivePaths,
  type ExecutionSensitiveMatch,
} from "./execution-sensitive.js";
import { githubRepoTarget } from "./github.js";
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
  files: PrChangedFile[];
  filesIncomplete: boolean;
  trust: {
    checkoutPolicy: FactoryConfig["worktree"]["prCheckout"];
    authorTrusted: boolean;
    requiresUntrustedException: boolean;
  };
  controlPlane: {
    paths: string[];
    requiresException: boolean;
  };
  risk: RiskAssessment & {
    executionSensitive: ExecutionSensitiveMatch[];
    effectiveHighRisk: boolean;
  };
  approval: {
    mode: FactoryConfig["security"]["prExceptionMode"];
    requiredExceptions: PrExceptionKind[];
    approved: boolean;
    artifactPath?: string;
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
  const trusted = authorTrusted(config, metadata);
  const requiresUntrustedException = config.worktree.prCheckout !== "never" && !trusted;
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
  return {
    number: metadata.number,
    title: metadata.title,
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
    headRefName: metadata.headRefName,
    headRefOid: metadata.headRefOid,
    baseRefName: metadata.baseRefName,
    baseRefOid: metadata.baseRefOid,
    files: metadata.files,
    filesIncomplete: metadata.filesIncomplete,
    trust: {
      checkoutPolicy: config.worktree.prCheckout,
      authorTrusted: trusted,
      requiresUntrustedException,
    },
    controlPlane: {
      paths: controlPlanePaths,
      requiresException: requiresControlPlaneException,
    },
    risk: {
      ...risk,
      executionSensitive,
      effectiveHighRisk: risk.highRisk || executionSensitive.length > 0,
    },
    approval: {
      mode: config.security.prExceptionMode,
      requiredExceptions,
      approved: requiredExceptions.length === 0 || approvalMatch.approved,
      ...(approvalMatch.artifactPath ? { artifactPath: approvalMatch.artifactPath } : {}),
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
