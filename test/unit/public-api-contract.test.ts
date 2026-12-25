import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type {
  CleanWorktreeOptions,
  FactoryWorkspace,
  OperationJournal,
  RecoverProjectOptions,
} from "../../src/index.js";

const source = readFileSync("src/index.ts", "utf8");

describe("programmatic root export contract", () => {
  test("exports the CLI-support runtime surface", () => {
    for (const name of [
      "loadConfig",
      "validateConfig",
      "FactoryError",
      "factoryErrorCode",
      "evaluateExecCommand",
      "createIssueWorktree",
      "cleanIssueWorktree",
      "createPrWorktree",
      "cleanPrWorktree",
      "worktreeStatus",
      "repairWorktree",
      "pruneFactoryWorktrees",
      "resolveFactoryPort",
      "syncProject",
      "uninstallProject",
      "recoverProject",
      "inspectPr",
      "runVerificationCommand",
    ]) {
      expect(source, name).toContain(name);
    }
  });

  test("exports associated public input and nested result types", () => {
    for (const name of [
      "SecurityConfig",
      "IsolationConfig",
      "ProjectDocumentConfig",
      "ProjectDocumentRetrieval",
      "PrInspection",
      "PrCleanupGuidance",
      "VerificationExecution",
      "PrApprovalArtifact",
      "PrExceptionKind",
      "PrReviewEvidence",
      "PrReviewEvidenceStatus",
      "PrReviewFindingCounts",
      "PrReviewKind",
      "PrReviewIntegrationEvidence",
      "PrReviewEvidenceAssessment",
      "PrReviewEvidenceScopeAssessment",
      "PrReviewIntegrationEvidenceAssessment",
      "PrReviewIntegrationEvidenceStatus",
    ]) {
      expect(source, name).toContain(name);
    }
    const typeSurface: {
      cleanOptions?: CleanWorktreeOptions;
      workspace?: FactoryWorkspace;
      operationJournal?: OperationJournal;
      recoveryOptions?: RecoverProjectOptions;
    } = {};
    expect(typeSurface).toEqual({});
  });

  test("does not re-export incidental implementation helpers", () => {
    for (const name of [
      "DEFAULT_CONFIG",
      "AGENT_ADAPTERS",
      "AgentAdapter",
      "slugify",
      "branchTypeFromLabels",
      "issueBranchName",
      "issueWorktreeName",
      "prWorktreeName",
      "renderWorktreeName",
    ]) {
      expect(source, name).not.toContain(name);
    }
  });
});
