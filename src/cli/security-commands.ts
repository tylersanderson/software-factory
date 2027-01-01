import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gh, ghApiMutation, ghUserLogin } from "../core/github-cli.js";
import { loadConfig, type FactoryConfig } from "../core/config.js";
import { parsePositiveInteger } from "../core/number.js";
import { FactoryError, factoryErrorCode } from "../core/errors.js";
import {
  appendAuditEntry,
  auditInputDigest,
  describeAuditAppendFailure,
  type AuditOutcome,
  type AuditStepType,
} from "../core/audit.js";
import { githubRepoArgs, githubRepoTarget } from "../core/github.js";
import { isRecord } from "../core/json-util.js";
import { runCommand, getPrimaryCheckoutRoot } from "../core/git.js";
import { isCommitOid } from "../core/oid.js";
import {
  LIFECYCLE_LABELS,
  fetchIssueLabelEvents,
  fetchIssueMetadata,
  latestFactoryReadyEvent,
  loadIssueLifecycleInspection,
  transitionIssueLifecycle,
  type LifecycleLabel,
} from "../core/lifecycle.js";
import {
  digestIssueSpec,
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
  type IssueReadyBindingRecord,
} from "../core/issue-ready-binding.js";
import { buildIssueOverlapReport } from "../core/issue-overlap.js";
import { checkIssueSpec, SPEC_BODY_MAX_CHARS } from "../core/spec-check.js";
import { fetchIssueComments } from "../core/issue-comments.js";
import {
  loadIssueOwnershipInspection,
  type IssueOwnershipInspection,
} from "../core/issue-ownership.js";
import {
  findMatchingPrApproval,
  listPrApprovals,
  prunePrApprovals,
  revokePrApprovals,
  writePrApprovalArtifact,
  type PrExceptionKind,
} from "../core/pr-approvals.js";
import {
  findMatchingPrEscalation,
  listPrEscalations,
  writePrEscalationRecord,
} from "../core/pr-escalations.js";
import { inspectPr, inspectPrMetadata, type PrInspection } from "../core/pr-inspection.js";
import { compactPrInspection } from "../core/pr-machine-output.js";
import type { PrMachineDetail } from "./machine-detail.js";
import { writePrReviewEvidence } from "../core/pr-review-evidence.js";
import { fetchPrMetadata, prMetadataPaths, type PrMetadata } from "../core/pr-metadata.js";
import {
  assertVerificationPassed,
  runPathScopedVerification,
  runVerificationCommand,
  type PathScopedVerificationResult,
  type VerificationExecution,
} from "../core/verification.js";
import { createPrWorktree, worktreeStatus } from "../core/worktree.js";
import { preferredBaseRef } from "../core/worktree-target.js";
import { readWorktreeGitFile, worktreeGitFileMatches } from "../core/worktree-gitfile.js";
import {
  changedWorktreePathsSinceBase,
  describeStatusDelta,
  worktreeStatusSnapshot,
} from "../core/worktree-mutation.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import { withFactoryLock } from "../core/lock.js";
import { isTrustedPrAuthor } from "../core/trust.js";
import { assertInteractiveTerminal, askOperator, openOperatorPrompt } from "./interactive.js";
import { JSON_TYPE_PREFIX, packageVersion } from "../core/package-meta.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { printPrCleanupGuidanceHuman } from "./pr-cleanup-guidance-output.js";

interface AuditGateStep {
  step: string;
  stepType: AuditStepType;
  issueNumber?: number;
  prNumber?: number;
  inputHash?: string;
}

const PUNCH_TO_HUMAN_CODES = new Set([
  "PR_APPROVAL_REQUIRED",
  "ISSUE_LIFECYCLE_REFUSED",
  "ISSUE_OWNERSHIP_REFUSED",
]);

function auditGateOutcome(error: unknown): AuditOutcome {
  const code = factoryErrorCode(error);
  return code !== undefined && PUNCH_TO_HUMAN_CODES.has(code) ? "punch_to_human" : "fail_workflow";
}

// Audit appends are best-effort here: a gate that already completed its
// mutation must not be re-failed by evidence writing. Failures surface as a
// bounded stderr warning and through doctor/verifyAuditChain.
function tryAppendAuditGate(
  primaryRoot: string,
  step: AuditGateStep,
  runId: string,
  outcome: AuditOutcome,
  exitCode: number | null,
  detailCode?: string,
): void {
  try {
    appendAuditEntry(primaryRoot, {
      runId,
      step: step.step,
      stepType: step.stepType,
      attempt: "first-pass",
      outcome,
      intentionalFailure: false,
      exitCode,
      ...(step.issueNumber !== undefined ? { issueNumber: step.issueNumber } : {}),
      ...(step.prNumber !== undefined ? { prNumber: step.prNumber } : {}),
      ...(step.inputHash !== undefined ? { inputHash: step.inputHash } : {}),
      ...(detailCode !== undefined ? { detailCode } : {}),
    });
  } catch (error) {
    // stderr only: stdout (including --json payloads) and exit status are unchanged.
    process.stderr.write(
      `warning: audit evidence for ${step.step} was not recorded (${describeAuditAppendFailure(error)}); run 'doctor' to inspect the audit store\n`,
    );
  }
}

function runAuditedGate<T>(primaryRoot: string, step: AuditGateStep, fn: () => T): T {
  const runId = randomUUID();
  try {
    const result = fn();
    tryAppendAuditGate(primaryRoot, step, runId, "pass", 0);
    return result;
  } catch (error) {
    tryAppendAuditGate(
      primaryRoot,
      step,
      runId,
      auditGateOutcome(error),
      1,
      factoryErrorCode(error),
    );
    throw error;
  }
}

async function runAuditedGateAsync<T>(
  primaryRoot: string,
  step: AuditGateStep,
  fn: () => Promise<T>,
): Promise<T> {
  const runId = randomUUID();
  try {
    const result = await fn();
    tryAppendAuditGate(primaryRoot, step, runId, "pass", 0);
    return result;
  } catch (error) {
    tryAppendAuditGate(
      primaryRoot,
      step,
      runId,
      auditGateOutcome(error),
      1,
      factoryErrorCode(error),
    );
    throw error;
  }
}

function leadingBoundedEvidence(value: string, maxLength: number): string {
  const sanitized = sanitizeProcessOutput(value, Math.max(maxLength, value.length + 128));
  if (sanitized.length <= maxLength) return sanitized;
  return `${sanitized.slice(0, maxLength)}\n[truncated ${sanitized.length - maxLength} characters]`;
}

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function writeInteractiveIssueReadyBinding(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
  input: {
    title: string;
    body?: string;
    readyEventCreatedAt: string;
    actorLogin: string;
  },
): { record: IssueReadyBindingRecord; commentId?: number } {
  const record = makeIssueReadyBindingRecord({
    issueNumber,
    title: input.title,
    ...(input.body !== undefined ? { body: input.body } : {}),
    readyEventCreatedAt: input.readyEventCreatedAt,
    actorLogin: input.actorLogin,
    recordedAt: new Date().toISOString(),
  });
  const response = ghApiMutation(
    primaryRoot,
    config.provider.remote,
    `issues/${issueNumber}/comments`,
    "POST",
    [`body=${renderIssueReadyBindingComment(record)}`],
    `unable to record issue #${issueNumber} ready specification binding through the GitHub API`,
  );
  return {
    record,
    ...(isRecord(response) && typeof response.id === "number" ? { commentId: response.id } : {}),
  };
}

function printInspectionHuman(inspection: PrInspection, cliPrefix = "sfactory"): void {
  process.stdout.write(
    `PR #${inspection.number}: ${sanitizeProcessOutput(inspection.title, 500)}\n` +
      `  Author: ${sanitizeProcessOutput(inspection.authorLogin ?? "unknown", 200)}\n` +
      `  Head: ${sanitizeProcessOutput(inspection.headRefName, 200)} ${inspection.headRefOid}\n` +
      `  Base: ${sanitizeProcessOutput(inspection.baseRefName, 200)} ${inspection.baseRefOid}\n` +
      `  Files: ${inspection.files.length}${inspection.filesIncomplete ? " (list incomplete)" : ""}\n` +
      `  Trusted author (checkout policy): ${inspection.trust.authorTrusted ? "yes" : "no"}\n` +
      (inspection.trust.requiresHostExecutionApproval
        ? "  Host execution approval required: yes (author is not explicitly trusted)\n"
        : "") +
      `  Control plane: ${
        inspection.controlPlane.paths.length > 0
          ? (
              Object.entries(inspection.controlPlane.categories) as [
                keyof PrInspection["controlPlane"]["categories"],
                string[],
              ][]
            )
              .filter(([, paths]) => paths.length > 0)
              .map(
                ([category, paths]) =>
                  `${category} (${paths.map((item) => sanitizeProcessOutput(item, 300)).join(", ")})`,
              )
              .join("; ")
          : "none"
      }\n` +
      `  Risk: ${inspection.risk.effectiveHighRisk ? "high" : "not classified high"}\n` +
      `  Required exceptions: ${inspection.approval.requiredExceptions.join(", ") || "none"}\n` +
      (inspection.approval.requiredExceptions.length > 0
        ? `  Escalation record: ${inspection.approval.escalation.matched ? "present" : "missing"}\n`
        : "") +
      `  Approval: ${inspection.approval.approved ? "satisfied" : "missing"}\n` +
      `  Review evidence: ${inspection.review.status}${
        inspection.review.warning
          ? ` (warning${inspection.review.problems[0] ? `: ${sanitizeProcessOutput(inspection.review.problems[0], 300)}` : ""})`
          : inspection.review.required
            ? ""
            : " (not required)"
      }\n` +
      (inspection.review.integration.required
        ? `  Feature review evidence: ${inspection.review.feature.status}${
            inspection.review.feature.problems[0]
              ? ` (${sanitizeProcessOutput(inspection.review.feature.problems[0], 300)})`
              : ""
          }\n` +
          `  Integration review evidence: ${inspection.review.integration.status}${
            inspection.review.integration.problems[0]
              ? ` (${sanitizeProcessOutput(inspection.review.integration.problems[0], 300)})`
              : ""
          }\n`
        : "") +
      (!inspection.approval.approved && inspection.approval.requiredExceptions.length > 0
        ? inspection.approval.escalation.matched
          ? `  Next: ${cliPrefix} pr approve ${inspection.number}\n`
          : `  Next: ${cliPrefix} pr request-approval ${inspection.number} (then ${cliPrefix} pr approve ${inspection.number})\n`
        : ""),
  );
  if (inspection.cleanupGuidance) printPrCleanupGuidanceHuman(inspection.cleanupGuidance);
}

function parseNonNegativeInteger(input: string | undefined, flag: string): number {
  if (input === undefined || !/^\d+$/.test(input)) {
    throw new FactoryError("CLI_USAGE", `${flag} requires a non-negative integer`);
  }
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value > 1_000_000) {
    throw new FactoryError("CLI_USAGE", `${flag} is outside the supported range`);
  }
  return value;
}

function requiredOidFlag(input: string | undefined, flag: string): string {
  if (input === undefined || !isCommitOid(input)) {
    throw new FactoryError("CLI_USAGE", `${flag} requires a 40-character commit SHA`);
  }
  return input.toLowerCase();
}

export function recordPrReviewCli(
  cwd: string,
  input: Parameters<typeof recordPrReviewCliImpl>[1],
  json: boolean,
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const specIssue = /^\d+$/.test(input.issue ?? "") ? Number(input.issue) : undefined;
  runAuditedGate(
    primaryRoot,
    {
      step: "pr.record-review",
      stepType: "agent",
      ...(specIssue !== undefined ? { issueNumber: specIssue } : {}),
      inputHash: auditInputDigest(
        JSON.stringify({
          issue: input.issue,
          head: input.head,
          mergeBase: input.mergeBase,
          kind: input.kind,
          firstParent: input.firstParent,
          upstream: input.upstream,
          featureHead: input.featureHead,
          featureMergeBase: input.featureMergeBase,
          standardsFindings: input.standardsFindings,
          specFindings: input.specFindings,
          criticalFindings: input.criticalFindings,
          highFindings: input.highFindings,
          mediumFindings: input.mediumFindings,
          lowFindings: input.lowFindings,
        }),
      ),
    },
    () => {
      recordPrReviewCliImpl(cwd, input, json);
    },
  );
}

function recordPrReviewCliImpl(
  cwd: string,
  input: {
    issue?: string;
    head?: string;
    mergeBase?: string;
    kind?: string;
    firstParent?: string;
    upstream?: string;
    featureHead?: string;
    featureMergeBase?: string;
    standardsFindings?: string;
    specFindings?: string;
    criticalFindings?: string;
    highFindings?: string;
    mediumFindings?: string;
    lowFindings?: string;
  },
  json: boolean,
): void {
  if (!input.issue) throw new FactoryError("CLI_USAGE", "pr record-review requires --issue <n>");
  const specIssue = parsePositiveInteger(input.issue, "--issue", "CLI_USAGE");
  const headOid = requiredOidFlag(input.head, "--head");
  const mergeBaseOid = requiredOidFlag(input.mergeBase, "--merge-base");
  const reviewKind = input.kind ?? "feature";
  if (reviewKind !== "feature" && reviewKind !== "integration") {
    throw new FactoryError("CLI_USAGE", "--kind must be feature or integration");
  }
  const integrationFlags = [
    input.firstParent,
    input.upstream,
    input.featureHead,
    input.featureMergeBase,
  ];
  if (reviewKind === "feature" && integrationFlags.some((value) => value !== undefined)) {
    throw new FactoryError(
      "CLI_USAGE",
      "--first-parent, --upstream, --feature-head, and --feature-merge-base require --kind integration",
    );
  }
  if (reviewKind === "integration" && integrationFlags.some((value) => value === undefined)) {
    throw new FactoryError(
      "CLI_USAGE",
      "--kind integration requires --first-parent, --upstream, --feature-head, and --feature-merge-base commit SHAs",
    );
  }
  const integration =
    reviewKind === "integration"
      ? {
          firstParentOid: requiredOidFlag(input.firstParent, "--first-parent"),
          upstreamOid: requiredOidFlag(input.upstream, "--upstream"),
          featureHeadOid: requiredOidFlag(input.featureHead, "--feature-head"),
          featureMergeBaseOid: requiredOidFlag(input.featureMergeBase, "--feature-merge-base"),
        }
      : undefined;
  if (integration && mergeBaseOid !== integration.upstreamOid) {
    throw new FactoryError(
      "CLI_USAGE",
      "--kind integration requires --merge-base and --upstream to be the same incorporated upstream commit",
    );
  }
  const findingCounts = {
    standards: parseNonNegativeInteger(input.standardsFindings, "--standards-findings"),
    spec: parseNonNegativeInteger(input.specFindings, "--spec-findings"),
  };
  const totalFindings = findingCounts.standards + findingCounts.spec;
  const severityFlags = [
    { flag: "--critical-findings", value: input.criticalFindings },
    { flag: "--high-findings", value: input.highFindings },
    { flag: "--medium-findings", value: input.mediumFindings },
    { flag: "--low-findings", value: input.lowFindings },
  ];
  if (totalFindings > 0 && severityFlags.some((entry) => entry.value === undefined)) {
    throw new FactoryError(
      "CLI_USAGE",
      "--critical-findings, --high-findings, --medium-findings, and --low-findings are required when total findings are non-zero",
    );
  }
  const severityCounts = {
    critical:
      input.criticalFindings === undefined
        ? 0
        : parseNonNegativeInteger(input.criticalFindings, "--critical-findings"),
    high:
      input.highFindings === undefined
        ? 0
        : parseNonNegativeInteger(input.highFindings, "--high-findings"),
    medium:
      input.mediumFindings === undefined
        ? 0
        : parseNonNegativeInteger(input.mediumFindings, "--medium-findings"),
    low:
      input.lowFindings === undefined
        ? 0
        : parseNonNegativeInteger(input.lowFindings, "--low-findings"),
  };
  const severityTotal =
    severityCounts.critical + severityCounts.high + severityCounts.medium + severityCounts.low;
  if (severityTotal !== totalFindings) {
    throw new FactoryError(
      "CLI_USAGE",
      totalFindings === 0
        ? "severity finding flags must be zero or omitted when total findings are zero"
        : "severity finding counts must sum to --standards-findings + --spec-findings",
    );
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      "repository remote could not be resolved safely; review evidence was not recorded",
    );
  }
  const written = writePrReviewEvidence(primaryRoot, {
    repository,
    specIssue,
    headOid,
    mergeBaseOid,
    reviewKind,
    ...(integration ? { integration } : {}),
    severityCounts,
    findingCounts,
    skill: config.review.skill,
    packageVersion: packageVersion(),
  });
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-review-evidence-record`,
      path: written.path,
      evidence: written.evidence,
    });
    return;
  }
  process.stdout.write(
    `Review evidence recorded: ${written.path}\n` +
      `  Spec issue: #${written.evidence.specIssue}\n` +
      `  Head: ${written.evidence.headOid}\n` +
      `  Merge-base: ${written.evidence.mergeBaseOid}\n` +
      `  Review kind: ${written.evidence.reviewKind ?? "feature"}\n` +
      (written.evidence.integration
        ? `  Integration commits: first-parent=${written.evidence.integration.firstParentOid}, upstream=${written.evidence.integration.upstreamOid}, feature-head=${written.evidence.integration.featureHeadOid}, feature-merge-base=${written.evidence.integration.featureMergeBaseOid}\n`
        : "") +
      `  Findings: standards=${written.evidence.findingCounts.standards}, spec=${written.evidence.findingCounts.spec}\n` +
      `  Severities: critical=${written.evidence.severityCounts?.critical ?? 0}, high=${written.evidence.severityCounts?.high ?? 0}, medium=${written.evidence.severityCounts?.medium ?? 0}, low=${written.evidence.severityCounts?.low ?? 0}\n` +
      "  Note: workflow evidence only; it is not approval, authorization, or merge eligibility.\n",
  );
}

export function inspectPrCli(
  cwd: string,
  input: string,
  json: boolean,
  detail?: PrMachineDetail,
): void {
  if (!json && detail !== undefined) {
    throw new FactoryError("CLI_USAGE", "--detail requires --json");
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const inspection = inspectPr(primaryRoot, parsePositiveInteger(input, "PR number"), config);
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-inspection`,
      ...((detail ?? "full") === "compact"
        ? compactPrInspection(inspection)
        : { detail: "full" as const, ...inspection }),
    });
  } else printInspectionHuman(inspection, inferCliPrefix(primaryRoot));
}

function humanVerificationEvidence(
  execution: VerificationExecution,
  indent: string,
  includePassedExecutionOutput = false,
): string {
  if (execution.passed && !includePassedExecutionOutput) {
    return execution.stderrTail ? `${indent}stderr tail:\n${execution.stderrTail}\n` : "";
  }
  return (
    (execution.stdoutTail ? `${indent}stdout tail:\n${execution.stdoutTail}\n` : "") +
    (execution.stderrTail ? `${indent}stderr tail:\n${execution.stderrTail}\n` : "")
  );
}

function printVerification(
  type: string,
  execution: VerificationExecution,
  extra: object,
  json: boolean,
  includePassedExecutionOutput = false,
): void {
  const payload = { type, ...extra, execution };
  if (json) {
    printJson(payload);
    return;
  }
  process.stdout.write(
    `Verification ${execution.passed ? "passed" : "failed"}: ${sanitizeProcessOutput(execution.command, 500)}\n` +
      `  Mode: ${execution.mode}${execution.runner ? ` (${execution.runner})` : ""}\n` +
      `  Exit: ${execution.status ?? `signal ${execution.signal ?? "unknown"}`}${execution.timedOut ? " (timed out)" : ""}\n` +
      humanVerificationEvidence(execution, "  ", includePassedExecutionOutput),
  );
}

function printPathScopedVerification(
  type: string,
  result: PathScopedVerificationResult,
  extra: object,
  json: boolean,
  includePassedExecutionOutput = false,
): void {
  const payload = { type, ...extra, pathScopes: result };
  if (json) {
    printJson(payload);
    return;
  }
  process.stdout.write(
    `Verification ${result.passed ? "passed" : "failed"}: path-scoped selection
` +
      `  Changed files: ${result.changedFiles.length}${result.filesIncomplete ? " (metadata incomplete)" : ""}
` +
      `  Fallback to root command: ${result.fallback ? "yes" : "no"}
` +
      result.executions
        .map(
          (execution) =>
            `  ${execution.scope ? `Scope ${execution.scope}` : "Root command"}: ${execution.passed ? "passed" : "failed"} — ${sanitizeProcessOutput(execution.command, 500)}
` +
            `    Exit: ${execution.status ?? `signal ${execution.signal ?? "unknown"}`}${execution.timedOut ? " (timed out)" : ""}
` +
            humanVerificationEvidence(execution, "    ", includePassedExecutionOutput),
        )
        .join(""),
  );
}

function assertHostPrExecutionApproved(
  primaryRoot: string,
  config: FactoryConfig,
  metadata: PrMetadata,
  prNumber: number,
  mode: "isolated" | "host",
): void {
  if (mode !== "host" || config.worktree.prCheckout !== "any-author") return;
  if (isTrustedPrAuthor(config, metadata.authorLogin)) return;
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} host execution requires operator approval, but the repository remote could not be resolved safely`,
    );
  }
  const match = findMatchingPrApproval(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: ["untrusted"],
  });
  if (!match.approved) {
    const detail = match.problems.length > 0 ? ` ${match.problems.join("; ")}.` : "";
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} host execution by an untrusted author requires explicit operator approval.${detail}`,
    );
  }
}

export function verifyPrCli(
  cwd: string,
  input: string,
  command: string | undefined,
  json: boolean,
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  runAuditedGate(
    primaryRoot,
    {
      step: command === undefined ? "pr.verify" : "pr.exec",
      stepType: "agent",
      ...(/^\d+$/.test(input) ? { prNumber: Number(input) } : {}),
      inputHash: auditInputDigest(JSON.stringify({ pr: input, command: command ?? null })),
    },
    () => {
      verifyPrCliImpl(cwd, input, command, json);
    },
  );
}

function verifyPrCliImpl(
  cwd: string,
  input: string,
  command: string | undefined,
  json: boolean,
): void {
  const prNumber = parsePositiveInteger(input, "PR number");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const metadataBefore = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  const active = createPrWorktree(cwd, input, {});
  const metadata = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  if (
    metadata.headRefOid.toLowerCase() !== metadataBefore.headRefOid.toLowerCase() ||
    metadata.baseRefOid.toLowerCase() !== metadataBefore.baseRefOid.toLowerCase()
  ) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} metadata changed while verification was being prepared; the operator must re-review the new exact head/base revision`,
    );
  }
  const headBefore = runCommand("git", ["rev-parse", "HEAD"], active.path).stdout.trim();
  if (headBefore.toLowerCase() !== metadata.headRefOid.toLowerCase()) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} worktree HEAD does not match current server metadata; clean/recreate the worktree and re-review approval before execution`,
    );
  }
  const mode =
    config.security.prExecutionMode === "isolated" ? ("isolated" as const) : ("host" as const);
  assertHostPrExecutionApproved(primaryRoot, config, metadata, prNumber, mode);
  const verificationCommand = command ?? config.verifyCommand;
  const usePathScopes = command === undefined && Object.keys(config.pathScopes).length > 0;
  const gitFileBefore = readWorktreeGitFile(active.path);
  const statusBefore = worktreeStatusSnapshot(active.path);
  const verification:
    | { kind: "single"; execution: VerificationExecution }
    | { kind: "scoped"; pathScoped: PathScopedVerificationResult } = usePathScopes
    ? {
        kind: "scoped",
        pathScoped: runPathScopedVerification(
          config,
          active.path,
          prMetadataPaths(metadata),
          mode,
          { filesIncomplete: metadata.filesIncomplete },
        ),
      }
    : {
        kind: "single",
        execution: runVerificationCommand(config, active.path, verificationCommand, mode),
      };
  const gitFileIntact = worktreeGitFileMatches(active.path, gitFileBefore);
  // If the post-execution status itself cannot be read, the repository
  // metadata was corrupted in a way the intact gitfile does not capture;
  // either outcome is a mutation failure rather than a usable worktree.
  let statusAfter: string | undefined;
  let headAfter: string | undefined;
  if (gitFileIntact) {
    try {
      statusAfter = worktreeStatusSnapshot(active.path);
    } catch {
      statusAfter = undefined;
    }
    const headAfterResult = runCommand("git", ["rev-parse", "HEAD"], active.path, {
      allowFailure: true,
    });
    headAfter = headAfterResult.ok ? headAfterResult.stdout.trim() : undefined;
  }
  const workingTreeClean =
    gitFileIntact && statusAfter !== undefined && statusBefore === statusAfter;
  const stableHead =
    gitFileIntact &&
    headAfter !== undefined &&
    headAfter.toLowerCase() === headBefore.toLowerCase();
  const outputType = command
    ? `${JSON_TYPE_PREFIX}.pr-command-result`
    : `${JSON_TYPE_PREFIX}.pr-verification`;
  const prEvidence = {
    pr: {
      number: prNumber,
      path: active.path,
      headRefOid: metadata.headRefOid,
      baseRefOid: metadata.baseRefOid,
      worktreeHeadBefore: headBefore,
      ...(headAfter ? { worktreeHeadAfter: headAfter } : {}),
      stableHead,
      workingTreeClean,
    },
  };
  const postExecutionIntegrityFailed = !gitFileIntact || !workingTreeClean || !stableHead;
  if (verification.kind === "scoped") {
    printPathScopedVerification(
      outputType,
      verification.pathScoped,
      prEvidence,
      json,
      postExecutionIntegrityFailed,
    );
  } else {
    printVerification(
      outputType,
      verification.execution,
      prEvidence,
      json,
      postExecutionIntegrityFailed,
    );
  }
  if (!gitFileIntact) {
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `PR #${prNumber} verification command altered the worktree .git metadata file in ${active.path}; the worktree is unsafe and its git evidence can no longer be trusted. Clean it with '${inferCliPrefix(primaryRoot)} worktree clean --pr ${prNumber}' and report the behavior rather than reusing it.`,
    );
  }
  if (!workingTreeClean) {
    const delta =
      statusAfter !== undefined
        ? describeStatusDelta(statusBefore, statusAfter)
        : "post-execution git metadata is unreadable";
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `PR #${prNumber} verification command mutated tracked files or created new non-ignored files in the host PR worktree${delta ? ` (${delta})` : ""}; the worktree is unsafe and must not be reused. Clean it with '${inferCliPrefix(primaryRoot)} worktree clean --pr ${prNumber}' and report the behavior.`,
    );
  }
  if (!stableHead) {
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `PR #${prNumber} verification command changed the worktree HEAD from ${headBefore} to ${headAfter ?? "an unreadable revision"}; verification evidence is not tied to a stable immutable revision`,
    );
  }
  if (verification.kind === "scoped") {
    const failed = verification.pathScoped.executions.find((item) => !item.passed);
    if (failed) {
      assertVerificationPassed(
        failed,
        `PR #${prNumber} verification${failed.scope ? ` for path scope ${failed.scope}` : ""}`,
      );
    }
  } else {
    assertVerificationPassed(verification.execution, `PR #${prNumber} verification`);
  }
}

export function verifyIssueWorktreeCli(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  runAuditedGate(
    primaryRoot,
    {
      step: "worktree.verify",
      stepType: "agent",
      ...(/^\d+$/.test(input) ? { issueNumber: Number(input) } : {}),
      inputHash: auditInputDigest(JSON.stringify({ issue: input })),
    },
    () => {
      verifyIssueWorktreeCliImpl(cwd, input, json);
    },
  );
}

function verifyIssueWorktreeCliImpl(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const status = worktreeStatus(cwd, input, "issue");
  if (!status.exists || !status.registered) {
    throw new FactoryError(
      "WORKTREE_INVALID",
      `issue worktree #${input} does not exist or is not registered`,
    );
  }
  const issue = {
    number: parsePositiveInteger(input, "issue number"),
    path: status.path,
    ...(status.head ? { head: status.head } : {}),
  };
  if (Object.keys(config.pathScopes).length === 0) {
    const execution = runVerificationCommand(config, status.path, config.verifyCommand, "host");
    printVerification(`${JSON_TYPE_PREFIX}.worktree-verification`, execution, { issue }, json);
    assertVerificationPassed(execution, `issue worktree #${input} verification`);
    return;
  }
  const result = runPathScopedVerification(
    config,
    status.path,
    changedWorktreePathsSinceBase(status.path, preferredBaseRef(primaryRoot, config)),
    "host",
  );
  printPathScopedVerification(`${JSON_TYPE_PREFIX}.worktree-verification`, result, { issue }, json);
  const failed = result.executions.find((execution) => !execution.passed);
  if (failed) {
    assertVerificationPassed(
      failed,
      `issue worktree #${input} verification${failed.scope ? ` for path scope ${failed.scope}` : ""}`,
    );
  }
}

export function requestPrApprovalCli(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  runAuditedGate(
    primaryRoot,
    {
      step: "pr.request-approval",
      stepType: "human",
      ...(/^\d+$/.test(input) ? { prNumber: Number(input) } : {}),
      inputHash: auditInputDigest(JSON.stringify({ pr: input })),
    },
    () => {
      requestPrApprovalCliImpl(cwd, input, json);
    },
  );
}

function requestPrApprovalCliImpl(cwd: string, input: string, json: boolean): void {
  assertInteractiveTerminal("PR escalation request");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const prNumber = parsePositiveInteger(input, "PR number");
  const metadata = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  const inspection = inspectPrMetadata(primaryRoot, metadata, config);
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      "unable to resolve safe repository identity for escalation",
    );
  }
  if (inspection.approval.requiredExceptions.length === 0) {
    if (json) {
      printJson({
        type: `${JSON_TYPE_PREFIX}.pr-escalation-record`,
        prNumber,
        required: false,
      });
      return;
    }
    process.stdout.write(
      `No approval exceptions are required for PR #${prNumber}; no escalation record is needed.\n`,
    );
    return;
  }
  const actor = ghUserLogin(primaryRoot);
  const written = writePrEscalationRecord(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: inspection.approval.requiredExceptions,
    ...(actor ? { requestedBy: actor } : {}),
  });
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-escalation-record`,
      prNumber,
      required: true,
      path: written.path,
      record: written.record,
    });
    return;
  }
  process.stdout.write(
    `Wrote local PR escalation record: ${written.path}\n` +
      `  Exceptions covered: ${written.record.exceptionKinds.join(", ")}\n` +
      `  Next: ${inferCliPrefix(primaryRoot)} pr approve ${prNumber}\n`,
  );
}

export async function approvePrCli(cwd: string, input: string): Promise<void> {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  await runAuditedGateAsync(
    primaryRoot,
    {
      step: "pr.approve",
      stepType: "human",
      ...(/^\d+$/.test(input) ? { prNumber: Number(input) } : {}),
      inputHash: auditInputDigest(JSON.stringify({ pr: input })),
    },
    () => approvePrCliImpl(cwd, input),
  );
}

async function approvePrCliImpl(cwd: string, input: string): Promise<void> {
  assertInteractiveTerminal("PR approval");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const prNumber = parsePositiveInteger(input, "PR number");
  const metadata = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  const inspection = inspectPrMetadata(primaryRoot, metadata, config);
  printInspectionHuman(inspection, inferCliPrefix(primaryRoot));
  if (inspection.approval.requiredExceptions.length === 0) {
    process.stdout.write("No approval exceptions are required for this PR.\n");
    return;
  }
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository)
    throw new FactoryError(
      "GITHUB_API_ERROR",
      "unable to resolve safe repository identity for approval",
    );
  const cliPrefix = inferCliPrefix(primaryRoot);
  const choices = inspection.approval.requiredExceptions;
  // The ordering gate binds every selectable kind because the escalation record
  // written by `pr request-approval` covers all required exceptions; failing
  // fast here avoids an interactive prompt that cannot succeed.
  const escalation = findMatchingPrEscalation(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: choices,
  });
  if (!escalation.matched) {
    const detail = escalation.problems.length > 0 ? ` ${escalation.problems.join("; ")}.` : "";
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} approval requires a fresh escalation record created by \`${cliPrefix} pr request-approval ${prNumber}\` before approval.${detail}`,
    );
  }
  process.stdout.write(
    `Exception choices: ${choices.map((kind, index) => `${index + 1}=${kind}`).join(" ")}\n` +
      "Enter numbers separated by commas, 'all', or 'abort': ",
  );
  const answer = (await askOperator("")).toLowerCase();
  if (answer === "abort" || answer === "a" || answer === "") {
    throw new FactoryError("CLI_USAGE", "PR approval aborted by operator");
  }
  let selected: PrExceptionKind[];
  if (answer === "all") selected = choices;
  else {
    const indexes = answer
      .split(/[,\s]+/)
      .filter(Boolean)
      .map((item) => Number(item));
    selected = indexes
      .map((index) => choices[index - 1])
      .filter((kind): kind is PrExceptionKind => Boolean(kind));
    if (selected.length !== indexes.length || selected.length === 0) {
      throw new FactoryError("CLI_USAGE", "invalid exception selection");
    }
  }
  const actor = ghUserLogin(primaryRoot);
  const written = writePrApprovalArtifact(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: selected,
    ...(actor ? { approvedBy: actor } : {}),
  });
  process.stdout.write(`Wrote local PR approval artifact: ${written.path}\n`);
  if (selected.length < choices.length) {
    process.stdout.write(
      `Warning: approval is partial; missing ${choices.filter((kind) => !selected.includes(kind)).join(", ")}\n`,
    );
  }
}

export function inspectIssueCli(
  cwd: string,
  inputValue: string,
  json: boolean,
  view: "compact" | "full" = "compact",
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositiveInteger(inputValue, "issue number");
  const inspection = loadIssueLifecycleInspection(primaryRoot, issueNumber, config);
  const ownership = loadIssueOwnershipInspection(
    primaryRoot,
    issueNumber,
    config,
    inspection.issue.labels,
  );
  const status = worktreeStatus(primaryRoot, inputValue, "issue");
  const worktree = {
    path: status.path,
    exists: status.exists,
    registered: status.registered,
    available: status.exists && status.registered && status.issues.length === 0,
    dirty: status.dirty,
    ...(status.branch ? { branch: status.branch } : {}),
    issues: status.issues,
    warnings: status.warnings,
  };
  if (json) {
    const issue = { ...inspection.issue };
    if (view === "compact") delete issue.body;
    printJson({
      type: `${JSON_TYPE_PREFIX}.issue-inspection`,
      ...inspection,
      issue,
      ownership,
      worktree,
      view,
    });
    return;
  }
  const ownershipLine = describeOwnershipForHuman(ownership);
  const acceptanceCriteriaLine =
    inspection.acceptanceCriteria.state === "valid"
      ? `  Acceptance criteria: ${inspection.acceptanceCriteria.ids.map((id) => sanitizeProcessOutput(id, 100)).join(", ")}\n`
      : inspection.acceptanceCriteria.state === "invalid"
        ? `  Acceptance criteria warning: ${sanitizeProcessOutput(inspection.acceptanceCriteria.warnings.join("; "), 800)}\n`
        : "";
  const readyBinding = inspection.readySpecBinding;
  const readyBindingLine = readyBinding
    ? `  Ready specification binding: ${readyBinding.state}${readyBinding.bindingCommentId !== undefined ? ` (comment ${readyBinding.bindingCommentId}${readyBinding.bindingCommentAuthorLogin ? ` by ${sanitizeProcessOutput(readyBinding.bindingCommentAuthorLogin, 200)}` : ""})` : ""}\n`
    : "  Ready specification binding: unavailable (no recorded ready event)\n";
  process.stdout.write(
    `Issue #${inspection.issue.number}: ${sanitizeProcessOutput(inspection.issue.title, 500)}\n` +
      `  Lifecycle: ${inspection.lifecycleState ?? "invalid/none"}\n` +
      `  Implementation allowed: ${inspection.implementationAllowed ? "yes" : "no"}\n` +
      readyBindingLine +
      (inspection.editedAfterReady
        ? "  Notice: issue was edited or commented after the latest verified ready approval evidence; re-review the current specification in GitHub.\n"
        : "") +
      `  Ready event actor: ${inspection.readyActor ?? "unknown"} (historical label evidence)${config.security.readyApprovers.length === 0 ? "; approval-author provenance optional" : ""}\n` +
      acceptanceCriteriaLine +
      `  Ownership: ${ownershipLine}\n` +
      (ownership.state === "claimed" ? `  Ownership continuity: ${ownership.continuity}\n` : "") +
      `  Issue worktree: ${worktree.available ? `available at ${worktree.path}` : `not available (${worktree.exists ? "present but invalid/incomplete" : "absent"})`}${worktree.dirty ? "; dirty" : ""}\n` +
      (ownership.problems.length
        ? `  Ownership diagnostics:\n${ownership.problems.map((item) => `  - ${item}`).join("\n")}\n`
        : "") +
      (inspection.problems.length
        ? `  Problems:\n${inspection.problems.map((item) => `  - ${item}`).join("\n")}\n`
        : ""),
  );
}

export function specCheckIssueCli(cwd: string, inputValue: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositiveInteger(inputValue, "issue number");
  const issue = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const result = checkIssueSpec(issue.body);
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.issue-spec-check`,
      issue: { number: issueNumber },
      advisory: true,
      ok: result.ok,
      findings: result.findings,
    });
    return;
  }
  process.stdout.write(
    `Issue #${issueNumber} specification check (advisory; never blocks readiness):\n` +
      (result.findings.length === 0
        ? "  No findings.\n"
        : result.findings
            .map(
              (finding) => `  - [${finding.code}] ${sanitizeProcessOutput(finding.message, 500)}`,
            )
            .join("\n") + "\n"),
  );
}

function describeOwnershipForHuman(ownership: IssueOwnershipInspection): string {
  if (ownership.state === "claimed" && ownership.record) {
    return (
      `claimed by ${sanitizeProcessOutput(ownership.record.owner.actorLogin, 200)} ` +
      `(session ${sanitizeProcessOutput(ownership.record.owner.sessionId, 200)}, action ${ownership.record.action}, recorded ${ownership.record.claimedAt})`
    );
  }
  if (ownership.state === "absent") {
    return ownership.legacyInProgress
      ? "absent (legacy in-progress issue; explicit takeover required)"
      : "absent (no recorded owner)";
  }
  if (ownership.state === "ambiguous") return "ambiguous";
  return "unknown";
}

// Deliberate subset of FACTORY_LIFECYCLE_LABELS, not a derived enumeration:
// `factory:failed` is intentionally excluded because a failed issue must return
// to `factory:draft` before mark-ready can approve it. Contract-tested by
// test/unit/lifecycle-labels-contract.test.ts.
const READY_APPROVAL_OR_RENEWAL_STATES: ReadonlySet<LifecycleLabel> = new Set([
  "factory:draft",
  "factory:needs-human",
  "factory:ready",
  "factory:in-progress",
  "factory:in-review",
]);

function issueReviewUrl(
  primaryRoot: string,
  config: FactoryConfig,
  issueNumber: number,
): string | undefined {
  const target = githubRepoTarget(primaryRoot, config.provider.remote);
  if (!target) return undefined;
  return `https://${target.host}/${target.owner}/${target.repo}/issues/${issueNumber}`;
}

function runOperatorTool(command: string, file: string): boolean {
  const parts = command.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  const result = spawnSync(parts[0]!, [...parts.slice(1), file], { stdio: "inherit" });
  return result.status === 0;
}

function displaySpecForReview(issueNumber: number, body: string | undefined): void {
  const pager = process.env.PAGER?.trim();
  if (pager && body !== undefined) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "sfactory-mark-ready-"));
    try {
      const file = path.join(dir, `issue-${issueNumber}-spec.md`);
      writeFileSync(file, body);
      if (runOperatorTool(pager, file)) return;
      process.stdout.write(
        `($PAGER '${sanitizeProcessOutput(pager, 200)}' did not display the specification; showing bounded evidence instead)\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const evidence = body
    ? leadingBoundedEvidence(body, SPEC_BODY_MAX_CHARS)
    : "(issue body unavailable or empty; open the issue in GitHub and review it before confirming)";
  process.stdout.write(
    `--- issue body evidence (untrusted text, bounded display) ---\n${evidence}\n--- end issue body evidence ---\n`,
  );
}

function editIssueBodyForReview(
  primaryRoot: string,
  config: FactoryConfig,
  issueNumber: number,
  currentBody: string,
): string {
  const editor = (process.env.VISUAL ?? process.env.EDITOR)?.trim();
  if (!editor) {
    throw new FactoryError(
      "CLI_USAGE",
      `issue mark-ready --edit requires $VISUAL or $EDITOR to name an editor; set one and retry, or run without --edit`,
    );
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "sfactory-mark-ready-edit-"));
  try {
    const file = path.join(dir, `issue-${issueNumber}-body.md`);
    writeFileSync(file, currentBody);
    if (!runOperatorTool(editor, file)) {
      throw new FactoryError(
        "COMMAND_FAILED",
        `editor '${sanitizeProcessOutput(editor, 200)}' did not complete successfully; issue #${issueNumber} body was not changed`,
      );
    }
    const edited = readFileSync(file, "utf8");
    if (edited === currentBody) return currentBody;
    ghApiMutation(
      primaryRoot,
      config.provider.remote,
      `issues/${issueNumber}`,
      "PATCH",
      [`body=${edited}`],
      `unable to update issue #${issueNumber} body through the GitHub API`,
    );
    process.stdout.write(
      `Issue #${issueNumber} body updated through the GitHub API; the edited text is what will be approved.\n`,
    );
    return edited;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface MarkReadyCliOptions {
  edit?: boolean;
  json?: boolean;
  dryRun?: boolean;
  allDrafts?: boolean;
  select?: boolean;
  limit?: number;
  full?: boolean;
}

interface MarkReadyIssueResult {
  number: number;
  title?: string;
  url?: string;
  outcome: "marked" | "skipped" | "failed";
  reason?: string;
  errorCode?: string;
  lifecycle?: string;
  specCheckFindings?: number;
  specDigest?: string;
  bindingCommentId?: number;
}

export async function markIssueReadyCli(
  cwd: string,
  inputValues: string[],
  options: MarkReadyCliOptions = {},
): Promise<void> {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  await runAuditedGateAsync(
    primaryRoot,
    {
      step: "issue.mark-ready",
      stepType: "human",
      ...(inputValues.length === 1 && /^\d+$/.test(inputValues[0]!)
        ? { issueNumber: Number(inputValues[0]) }
        : {}),
      inputHash: auditInputDigest(
        JSON.stringify({
          issues: inputValues,
          edit: options.edit === true,
          dryRun: options.dryRun === true,
          allDrafts: options.allDrafts === true,
          select: options.select === true,
          limit: options.limit ?? null,
          full: options.full === true,
        }),
      ),
    },
    () => markIssueReadyCliImpl(cwd, inputValues, options),
  );
}

async function markIssueReadyCliImpl(
  cwd: string,
  inputValues: string[],
  options: MarkReadyCliOptions,
): Promise<void> {
  assertInteractiveTerminal("marking an issue ready");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const json = options.json === true;
  const dryRun = options.dryRun === true;
  const explicitNumbers = inputValues.map((value) => parsePositiveInteger(value, "issue number"));
  const draftListing = options.allDrafts === true || options.select === true;
  const interactiveSelection =
    options.select === true || (!options.allDrafts && explicitNumbers.length === 0);
  if (options.allDrafts && options.select) {
    throw new FactoryError("CLI_USAGE", "--all-drafts cannot be combined with --select");
  }
  if (draftListing && explicitNumbers.length > 0) {
    throw new FactoryError(
      "CLI_USAGE",
      "--all-drafts and --select select open factory:draft issues and cannot be combined with explicit issue numbers",
    );
  }
  if (options.limit !== undefined && !draftListing) {
    throw new FactoryError("CLI_USAGE", "--limit requires --all-drafts or --select");
  }
  if (options.edit && explicitNumbers.length === 0) {
    throw new FactoryError("CLI_USAGE", "--edit requires explicit issue numbers");
  }
  if (options.edit && dryRun) {
    throw new FactoryError("CLI_USAGE", "--edit cannot be combined with --dry-run");
  }
  if (json && interactiveSelection && !options.allDrafts) {
    throw new FactoryError(
      "CLI_USAGE",
      "--json requires a non-prompt invocation: pass explicit issue numbers or --all-drafts",
    );
  }

  const results: MarkReadyIssueResult[] = [];
  let targets: number[];
  if (draftListing || interactiveSelection) {
    const drafts = fetchIssueRows(primaryRoot, config, {
      state: "factory:draft",
      limit: options.limit ?? 100,
    });
    const eligible = drafts.filter((issue) => !issue.lifecycleConflict);
    for (const issue of drafts.filter((entry) => entry.lifecycleConflict)) {
      results.push({
        number: issue.number,
        title: issue.title,
        outcome: "skipped",
        reason: `conflicting lifecycle labels (${issue.lifecycleLabels.join(", ")})`,
      });
    }
    if (interactiveSelection) {
      if (eligible.length === 0) {
        const message =
          drafts.length === 0
            ? "No open factory:draft issues found."
            : "No eligible open factory:draft issues found; all drafts have conflicting lifecycle labels.";
        if (json) {
          printJson(markReadyEnvelope(dryRun, results));
        } else {
          process.stdout.write(`${message}\n`);
        }
        return;
      }
      process.stdout.write(
        `Open factory:draft issues:\n${eligible
          .map((issue) => `  #${issue.number}  ${sanitizeProcessOutput(issue.title, 120)}`)
          .join("\n")}\n`,
      );
      const prompt = openOperatorPrompt();
      try {
        const answer = await prompt.ask(
          "Enter 'all' or space/comma-separated issue numbers to mark ready: ",
        );
        if (answer.trim().toLowerCase() === "all") {
          targets = eligible.map((issue) => issue.number);
        } else {
          targets = answer
            .split(/[\s,]+/)
            .filter(Boolean)
            .map((value) => parsePositiveInteger(value, "issue number"));
        }
      } finally {
        prompt.close();
      }
      if (targets.length === 0) {
        process.stdout.write("No issues selected; nothing changed.\n");
        return;
      }
    } else {
      targets = eligible.map((issue) => issue.number);
      if (!json) {
        process.stdout.write(
          `Selected ${targets.length} open factory:draft issue(s)${results.length > 0 ? ` (${results.length} skipped for conflicting lifecycle labels)` : ""}.\n`,
        );
      }
      if (targets.length === 0 && results.length === 0) {
        if (json) printJson(markReadyEnvelope(dryRun, results));
        else process.stdout.write("No open factory:draft issues found.\n");
        return;
      }
    }
  } else {
    targets = explicitNumbers;
  }
  targets = [...new Set(targets)];
  const batch = draftListing || targets.length > 1;

  for (const [index, issueNumber] of targets.entries()) {
    if (batch && !json) {
      process.stdout.write(`=== issue ${index + 1} of ${targets.length}: #${issueNumber} ===\n`);
    }
    try {
      results.push(markIssueReadyOnce(primaryRoot, config, issueNumber, options));
    } catch (error) {
      if (!batch) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const code = factoryErrorCode(error);
      results.push({
        number: issueNumber,
        outcome: "failed",
        reason: sanitizeProcessOutput(message, 500),
        ...(code !== undefined ? { errorCode: code } : {}),
      });
      if (!json) {
        process.stdout.write(
          `  failed${code ? ` [${code}]` : ""}: ${sanitizeProcessOutput(message, 500)}\n`,
        );
      }
    }
  }

  const summary = markReadySummary(results);
  if (json) {
    printJson(markReadyEnvelope(dryRun, results));
  } else {
    process.stdout.write(
      `Readiness review complete: ${summary.marked} marked, ${summary.skipped} skipped, ${summary.failed} failed.\n`,
    );
  }
  if (summary.failed > 0) process.exitCode = 1;
}

function markReadySummary(results: MarkReadyIssueResult[]): {
  marked: number;
  skipped: number;
  failed: number;
} {
  return {
    marked: results.filter((entry) => entry.outcome === "marked").length,
    skipped: results.filter((entry) => entry.outcome === "skipped").length,
    failed: results.filter((entry) => entry.outcome === "failed").length,
  };
}

function markReadyEnvelope(dryRun: boolean, results: MarkReadyIssueResult[]): object {
  return {
    type: `${JSON_TYPE_PREFIX}.issue-mark-ready`,
    dryRun,
    results,
    summary: markReadySummary(results),
  };
}

function markIssueReadyOnce(
  primaryRoot: string,
  config: FactoryConfig,
  issueNumber: number,
  options: MarkReadyCliOptions,
): MarkReadyIssueResult {
  const json = options.json === true;
  const inspection = loadIssueLifecycleInspection(primaryRoot, issueNumber, config);
  if (
    !inspection.lifecycleState ||
    !READY_APPROVAL_OR_RENEWAL_STATES.has(inspection.lifecycleState)
  ) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} is in lifecycle state '${inspection.lifecycleState ?? "invalid/none"}', not a state that can receive human readiness approval or digest-binding renewal` +
        (inspection.lifecycleState === "factory:failed"
          ? "; a failed issue requires an explicit transition back to factory:draft before it can re-enter the readiness lifecycle"
          : ""),
    );
  }
  const inReviewRenewal = inspection.lifecycleState === "factory:in-review";
  const operationDescription = inReviewRenewal
    ? "renewing the specification binding"
    : "marking the issue ready";
  const operatorLogin = ghUserLogin(primaryRoot);
  if (!operatorLogin) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to determine the GitHub actor ${operationDescription} for issue #${issueNumber}`,
    );
  }
  if (
    config.security.readyApprovers.length > 0 &&
    !config.security.readyApprovers.some(
      (login) => login.toLowerCase() === operatorLogin.toLowerCase(),
    )
  ) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `GitHub actor ${operatorLogin} is not in security.readyApprovers; issue #${issueNumber} was not mutated`,
    );
  }
  const preMutationEvents = fetchIssueLabelEvents(primaryRoot, issueNumber, config.provider.remote);
  if (preMutationEvents.incomplete) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} event history is incomplete, so the latest factory:ready binding point cannot be proven; no approval mutation was performed`,
    );
  }
  const preMutationComments = fetchIssueComments(primaryRoot, issueNumber, config.provider.remote);
  if (preMutationComments.incomplete) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} comment history is incomplete, so existing ready binding metadata cannot be proven; no approval mutation was performed`,
    );
  }
  const specCheck = checkIssueSpec(inspection.issue.body);
  const reviewUrl = issueReviewUrl(primaryRoot, config, issueNumber);
  if (!json) {
    process.stdout.write(
      (inReviewRenewal
        ? `Renewing the reviewed specification binding for issue #${issueNumber} (lifecycle remains factory:in-review): ${sanitizeProcessOutput(inspection.issue.title, 500)}\n`
        : `Approving issue #${issueNumber} for implementation: ${sanitizeProcessOutput(inspection.issue.title, 500)}\n`) +
        (reviewUrl ? `  Issue URL: ${reviewUrl}\n` : "") +
        `  Specification check warnings: ${specCheck.findings.length} (advisory; approval is not blocked)\n`,
    );
    if (options.full) {
      if (specCheck.findings.length > 0) {
        process.stdout.write(
          `Specification check findings:\n` +
            specCheck.findings
              .map(
                (finding) => `  - [${finding.code}] ${sanitizeProcessOutput(finding.message, 500)}`,
              )
              .join("\n") +
            "\n",
        );
      }
      displaySpecForReview(issueNumber, inspection.issue.body);
    }
  }
  if (options.dryRun) {
    return {
      number: issueNumber,
      title: inspection.issue.title,
      ...(reviewUrl !== undefined ? { url: reviewUrl } : {}),
      outcome: "marked",
      reason: "dry-run preview; no labels or comments were mutated",
      lifecycle: inspection.lifecycleState,
      specCheckFindings: specCheck.findings.length,
    };
  }
  let reviewedBody = inspection.issue.body ?? "";
  if (options.edit) {
    reviewedBody = editIssueBodyForReview(
      primaryRoot,
      config,
      issueNumber,
      inspection.issue.body ?? "",
    );
    if (options.full && reviewedBody !== (inspection.issue.body ?? "")) {
      displaySpecForReview(issueNumber, reviewedBody);
    }
  }
  const reviewedDigest = digestIssueSpec(inspection.issue.title, reviewedBody);

  const currentIssue = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const currentDigest = digestIssueSpec(currentIssue.title, currentIssue.body ?? "");
  if (currentDigest !== reviewedDigest) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} title or body changed while readiness review was open; restart interactive 'issue mark-ready' and review the current specification`,
    );
  }
  const initialLifecycleLabels = [...inspection.lifecycleLabels].sort();
  const currentLifecycleLabels = currentIssue.labels
    .filter((label): label is LifecycleLabel =>
      (LIFECYCLE_LABELS as readonly string[]).includes(label),
    )
    .sort();
  if (initialLifecycleLabels.join("\n") !== currentLifecycleLabels.join("\n")) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} lifecycle labels changed while readiness review was open; no approval mutation was performed`,
    );
  }

  const movedToReady =
    inspection.lifecycleState === "factory:draft" ||
    inspection.lifecycleState === "factory:needs-human";
  const result = movedToReady
    ? transitionIssueLifecycle(primaryRoot, issueNumber, "factory:ready", config)
    : undefined;
  const events = fetchIssueLabelEvents(primaryRoot, issueNumber, config.provider.remote);
  if (events.incomplete) {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} event history became incomplete before the ready binding could be written; inspect the issue before retrying`,
    );
  }
  const readyEvent = latestFactoryReadyEvent(events.events);
  if (!readyEvent?.createdAt) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to prove the latest factory:ready labeling event timestamp for issue #${issueNumber}`,
    );
  }
  const binding = writeInteractiveIssueReadyBinding(primaryRoot, issueNumber, config, {
    title: currentIssue.title,
    ...(currentIssue.body !== undefined ? { body: currentIssue.body } : {}),
    readyEventCreatedAt: readyEvent.createdAt,
    actorLogin: operatorLogin,
  });
  const confirmation = loadIssueLifecycleInspection(primaryRoot, issueNumber, config);
  const expectedLifecycleState = movedToReady ? "factory:ready" : inspection.lifecycleState;
  const expectedImplementationAllowed =
    expectedLifecycleState === "factory:ready" || expectedLifecycleState === "factory:in-progress";
  if (
    confirmation.lifecycleState !== expectedLifecycleState ||
    confirmation.lifecycleLabels.length !== 1 ||
    confirmation.readySpecBinding?.state !== "matched" ||
    confirmation.implementationAllowed !== expectedImplementationAllowed
  ) {
    const diagnostic = confirmation.readySpecBinding?.problem ?? confirmation.problems.join("; ");
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      `issue #${issueNumber} ready approval could not be confirmed after writing the binding (expected lifecycle '${expectedLifecycleState}' with implementationAllowed=${expectedImplementationAllowed ? "yes" : "no"}; actual lifecycle '${confirmation.lifecycleState ?? "invalid/none"}' with implementationAllowed=${confirmation.implementationAllowed ? "yes" : "no"}${diagnostic ? `; ${diagnostic}` : ""}). Stop and inspect the issue for concurrent edits, incomplete metadata, or competing approval metadata before retrying.`,
    );
  }
  if (!json) {
    process.stdout.write(
      (movedToReady
        ? `Issue #${issueNumber} marked factory:ready (removed: ${result?.removed.join(", ") || "none"})\n`
        : inReviewRenewal
          ? `Issue #${issueNumber} ready specification binding renewed (lifecycle remains factory:in-review; implementation remains ineligible)\n`
          : `Issue #${issueNumber} readiness approval renewed\n`) +
        `  Specification digest: sha256 ${binding.record.specDigest}${binding.commentId !== undefined ? ` (binding comment ${binding.commentId})` : ""}\n`,
    );
  }
  return {
    number: issueNumber,
    title: currentIssue.title,
    ...(reviewUrl !== undefined ? { url: reviewUrl } : {}),
    outcome: "marked",
    lifecycle: expectedLifecycleState,
    specCheckFindings: specCheck.findings.length,
    specDigest: binding.record.specDigest,
    ...(binding.commentId !== undefined ? { bindingCommentId: binding.commentId } : {}),
  };
}

function parseClaimMode(
  target: string,
  value: string | undefined,
): "fresh" | "resume" | "takeover" | undefined {
  if (target !== "factory:in-progress") {
    if (value !== undefined) {
      throw new FactoryError("CLI_USAGE", "--claim is only valid with --to factory:in-progress");
    }
    return undefined;
  }
  if (value !== "fresh" && value !== "resume" && value !== "takeover") {
    throw new FactoryError(
      "CLI_USAGE",
      "--claim must be one of: fresh, resume, takeover when transitioning to factory:in-progress",
    );
  }
  return value;
}

export function transitionIssueCli(
  cwd: string,
  inputValue: string,
  target: string | undefined,
  json: boolean,
  values: Record<string, string | boolean | undefined>,
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  runAuditedGate(
    primaryRoot,
    {
      step: "issue.transition",
      stepType: "agent",
      ...(/^\d+$/.test(inputValue) ? { issueNumber: Number(inputValue) } : {}),
      inputHash: auditInputDigest(
        JSON.stringify({ issue: inputValue, to: target ?? null, claim: values.claim ?? null }),
      ),
    },
    () => {
      transitionIssueCliImpl(cwd, inputValue, target, json, values);
    },
  );
}

function transitionIssueCliImpl(
  cwd: string,
  inputValue: string,
  target: string | undefined,
  json: boolean,
  values: Record<string, string | boolean | undefined>,
): void {
  if (!target || !(LIFECYCLE_LABELS as readonly string[]).includes(target)) {
    throw new FactoryError("CLI_USAGE", `--to must be one of: ${LIFECYCLE_LABELS.join(", ")}`);
  }
  if (target === "factory:ready") {
    throw new FactoryError(
      "ISSUE_LIFECYCLE_REFUSED",
      "use the interactive `issue mark-ready` command for human readiness approval",
    );
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositiveInteger(inputValue, "issue number");
  const claimInput = values.claim;
  const claimMode = parseClaimMode(target, typeof claimInput === "string" ? claimInput : undefined);
  const result = transitionIssueLifecycle(
    primaryRoot,
    issueNumber,
    target as LifecycleLabel,
    config,
    { ...(claimMode ? { claimMode } : {}) },
  );
  const payload = {
    type: `${JSON_TYPE_PREFIX}.issue-transition`,
    issue: { number: issueNumber },
    ...result,
  };
  if (json) printJson(payload);
  else
    process.stdout.write(
      `Issue #${issueNumber} transitioned to ${target}\n` +
        (result.claim
          ? `  Ownership: ${result.claim.outcome === "continued" ? "continued existing claim" : `${result.claim.mode} claim recorded`} for ${sanitizeProcessOutput(result.claim.owner.actorLogin, 200)} (session ${sanitizeProcessOutput(result.claim.owner.sessionId, 200)})\n`
          : ""),
    );
}

export function applyPrRiskLabelCli(cwd: string, inputValue: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const prNumber = parsePositiveInteger(inputValue, "PR number");
  const inspection = inspectPr(primaryRoot, prNumber, config);
  let applied = false;
  if (inspection.risk.effectiveHighRisk) {
    ghApiMutation(
      primaryRoot,
      config.provider.remote,
      `issues/${prNumber}/labels`,
      "POST",
      [`labels[]=${config.risk.label}`],
      `unable to apply risk label '${config.risk.label}' to PR #${prNumber}`,
    );
    applied = true;
  }
  const payload = {
    type: `${JSON_TYPE_PREFIX}.pr-risk-label`,
    pr: { number: prNumber },
    label: config.risk.label,
    applied,
    highRisk: inspection.risk.effectiveHighRisk,
    matches: inspection.risk.matches,
    executionSensitive: inspection.risk.executionSensitive,
  };
  if (json) printJson(payload);
  else
    process.stdout.write(
      applied
        ? `Applied ${config.risk.label} to PR #${prNumber}\n`
        : `PR #${prNumber} is not classified high risk\n`,
    );
}

interface IssueListRow {
  number: number;
  title: string;
  state: string;
  lifecycle?: LifecycleLabel;
  lifecycleLabels: LifecycleLabel[];
  lifecycleConflict: boolean;
  labels: string[];
  updatedAt?: string;
}

function fetchIssueRows(
  primaryRoot: string,
  config: FactoryConfig,
  options: { state?: LifecycleLabel; limit: number },
): IssueListRow[] {
  const args = [
    "issue",
    "list",
    "--json",
    "number,title,state,labels,updatedAt",
    "--limit",
    String(options.limit),
    ...githubRepoArgs(primaryRoot, config.provider.remote),
  ];
  if (options.state) {
    args.push("--label", options.state);
  } else {
    // Without --state, limit the fetch server-side to issues carrying any
    // lifecycle label. A plain `gh issue list --limit N` window of the newest
    // repo-wide issues could otherwise exclude every lifecycle-labeled issue
    // before client-side filtering ever sees them.
    const labelQuery = `label:${LIFECYCLE_LABELS.map((label) => `"${label}"`).join(",")} sort:created-desc`;
    args.push("--search", labelQuery);
  }
  const result = gh(args, primaryRoot, { allowFailure: true });
  if (!result.ok) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to list issues: ${sanitizeProcessOutput(result.stderr.trim() || result.stdout.trim())}`,
    );
  }
  let parsed: {
    number: number;
    title: string;
    state: string;
    labels?: { name?: string }[];
    updatedAt?: string;
  }[];
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
    if (!Array.isArray(parsed)) throw new TypeError("output is not an array");
  } catch {
    throw new FactoryError("GITHUB_API_ERROR", "unable to parse `gh issue list` output");
  }
  return parsed
    .map((issue) => {
      const labelNames = (issue.labels ?? []).flatMap((label) =>
        typeof label.name === "string" ? [label.name] : [],
      );
      const lifecycleLabels = labelNames.filter((label): label is LifecycleLabel =>
        (LIFECYCLE_LABELS as readonly string[]).includes(label),
      );
      const lifecycle = lifecycleLabels[0];
      return {
        number: issue.number,
        title: issue.title,
        state: issue.state,
        ...(lifecycle ? { lifecycle } : {}),
        lifecycleLabels,
        lifecycleConflict: lifecycleLabels.length > 1,
        labels: labelNames,
        ...(issue.updatedAt ? { updatedAt: issue.updatedAt } : {}),
      };
    })
    .filter((issue) => (options.state ? true : issue.lifecycle !== undefined));
}

export function listIssuesCli(
  cwd: string,
  options: { state?: string; limit?: number; json: boolean },
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new FactoryError("CLI_USAGE", "--limit must be an integer between 1 and 1000");
  }
  if (
    options.state !== undefined &&
    !(LIFECYCLE_LABELS as readonly string[]).includes(options.state)
  ) {
    throw new FactoryError("CLI_USAGE", `--state must be one of: ${LIFECYCLE_LABELS.join(", ")}`);
  }
  const rows = fetchIssueRows(primaryRoot, config, {
    ...(options.state !== undefined ? { state: options.state as LifecycleLabel } : {}),
    limit,
  });
  if (options.json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.issue-list`, issues: rows });
    return;
  }
  if (rows.length === 0) {
    process.stdout.write("No issues with factory lifecycle labels found.\n");
    return;
  }
  for (const issue of rows) {
    const lifecycle = issue.lifecycleConflict
      ? `conflicting (${issue.lifecycleLabels.join(",")})`
      : (issue.lifecycle ?? "-");
    process.stdout.write(
      `#${issue.number}  ${lifecycle.padEnd(20)}  ${sanitizeProcessOutput(issue.title, 120)}\n`,
    );
  }
}

export function overlapIssueCli(cwd: string, inputValue: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositiveInteger(inputValue, "issue number");
  const report = buildIssueOverlapReport(primaryRoot, issueNumber, config);
  if (json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.issue-overlap`, ...report });
    return;
  }
  const safe = (value: string, max = 200) => sanitizeProcessOutput(value, max);
  const describe = (items: { source: string; ref?: string }[]) =>
    items.map((item) => (item.ref ? `${item.source}:${safe(item.ref)}` : item.source)).join(",");
  let text = `Issue #${report.target.number}: ${safe(report.target.title, 500)}\n  Advisory overlap report (not approval evidence; no state was changed)\n  Compared active issues: ${report.comparedIssues.length}\n`;
  if (report.overlaps.length === 0) text += "  No overlapping active issues found.\n";
  for (const overlap of report.overlaps) {
    text += `  #${overlap.issue} ${overlap.lifecycle} [${overlap.confidence}${overlap.derivedOnly ? ", derived surfaces only" : ""}] ${safe(overlap.title, 120)}\n`;
    for (const item of overlap.paths) {
      text += `    - ${safe(item.path, 300)} [${item.confidence}${item.derivedSurface ? ", derived surface" : ""}] this: ${describe(item.targetEvidence)}; other: ${describe(item.otherEvidence)}\n`;
    }
  }
  if (report.warnings.length > 0) {
    text += `  Warnings:\n${report.warnings.map((item) => `  - ${item}`).join("\n")}\n`;
  }
  process.stdout.write(text);
}

export function listPrApprovalsCli(cwd: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const entries = listPrApprovals(primaryRoot);
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-approval-list`,
      approvals: entries.map((entry) => ({
        file: entry.file,
        ...(entry.artifact
          ? {
              repository: entry.artifact.repository,
              prNumber: entry.artifact.prNumber,
              headRefOid: entry.artifact.headRefOid,
              baseRefOid: entry.artifact.baseRefOid,
              exceptionKinds: entry.artifact.exceptionKinds,
              approvedAt: entry.artifact.approvedAt,
              ...(entry.artifact.approvedBy ? { approvedBy: entry.artifact.approvedBy } : {}),
            }
          : {}),
        ...(entry.malformed ? { malformed: entry.malformed } : {}),
      })),
    });
    return;
  }
  if (entries.length === 0) {
    process.stdout.write("No local PR approval artifacts exist.\n");
    return;
  }
  for (const entry of entries) {
    if (!entry.artifact) {
      process.stdout.write(
        `${sanitizeProcessOutput(entry.file, 300)}  malformed (${sanitizeProcessOutput(entry.malformed ?? "", 300)})\n`,
      );
      continue;
    }
    process.stdout.write(
      `${sanitizeProcessOutput(entry.file, 300)}  PR #${entry.artifact.prNumber}  ${entry.artifact.exceptionKinds.join("+")}  ${entry.artifact.approvedAt}${entry.artifact.approvedBy ? `  by ${sanitizeProcessOutput(entry.artifact.approvedBy, 300)}` : ""}\n`,
    );
  }
  process.stdout.write(
    `Approval artifacts are proof-of-intent, not cryptographic proof; revoke them with \`${inferCliPrefix(primaryRoot)} pr approvals revoke <pr>\`.\n`,
  );
}

export function listPrEscalationsCli(cwd: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const entries = listPrEscalations(primaryRoot);
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-escalation-list`,
      escalations: entries.map((entry) => ({
        file: entry.file,
        ...(entry.record
          ? {
              repository: entry.record.repository,
              prNumber: entry.record.prNumber,
              headRefOid: entry.record.headRefOid,
              baseRefOid: entry.record.baseRefOid,
              exceptionKinds: entry.record.exceptionKinds,
              requestedAt: entry.record.requestedAt,
              ...(entry.record.requestedBy ? { requestedBy: entry.record.requestedBy } : {}),
              expired: entry.expired === true,
            }
          : {}),
        ...(entry.malformed ? { malformed: entry.malformed } : {}),
      })),
    });
    return;
  }
  if (entries.length === 0) {
    process.stdout.write("No local PR escalation records exist.\n");
    return;
  }
  for (const entry of entries) {
    if (!entry.record) {
      process.stdout.write(
        `${sanitizeProcessOutput(entry.file, 300)}  malformed (${sanitizeProcessOutput(entry.malformed ?? "", 300)})\n`,
      );
      continue;
    }
    process.stdout.write(
      `${sanitizeProcessOutput(entry.file, 300)}  PR #${entry.record.prNumber}  ${entry.record.exceptionKinds.join("+")}  ${entry.record.requestedAt}${entry.record.requestedBy ? `  by ${sanitizeProcessOutput(entry.record.requestedBy, 300)}` : ""}${entry.expired ? "  (expired)" : ""}\n`,
    );
  }
  process.stdout.write(
    `Escalation records are proof-of-intent, not cryptographic proof; renew them with \`${inferCliPrefix(primaryRoot)} pr request-approval <pr>\`.\n`,
  );
}

export function revokePrApprovalsCli(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const prNumber = parsePositiveInteger(input, "PR number");
  const result = withFactoryLock(primaryRoot, "mutation", () =>
    revokePrApprovals(primaryRoot, prNumber),
  );
  if (json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-approval-revoke`,
      pr: { number: prNumber },
      removed: result.removed,
      kept: result.kept,
    });
    return;
  }
  if (result.removed.length === 0) {
    process.stdout.write(`No approval artifacts found for PR #${prNumber}.\n`);
    return;
  }
  process.stdout.write(
    `Revoked ${result.removed.length} approval artifact(s) for PR #${prNumber}:\n${result.removed.map((file) => `- ${file}`).join("\n")}\n`,
  );
}

export function prunePrApprovalsCli(
  cwd: string,
  options: { dryRun: boolean; includeMalformed: boolean; json: boolean },
): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const execute = () =>
    prunePrApprovals(primaryRoot, {
      dryRun: options.dryRun,
      includeMalformed: options.includeMalformed,
    });
  const result = options.dryRun ? execute() : withFactoryLock(primaryRoot, "mutation", execute);
  if (options.json) {
    printJson({
      type: `${JSON_TYPE_PREFIX}.pr-approvals-prune`,
      ...result,
      removed: result.removed.map((entry) => ({
        file: entry.file,
        path: entry.path,
        reason: entry.reason,
        ...(entry.prNumber !== undefined ? { prNumber: entry.prNumber } : {}),
        ...(entry.approvedAt ? { approvedAt: entry.approvedAt } : {}),
      })),
    });
    return;
  }
  if (result.removed.length === 0) {
    process.stdout.write(
      `${options.dryRun ? "Dry run: no" : "No"} approval artifacts are eligible for pruning.\n`,
    );
    return;
  }
  process.stdout.write(
    `${options.dryRun ? "Dry run: would prune" : "Pruned"} ${result.removed.length} approval artifact(s):\n${result.removed
      .map(
        (entry) =>
          `- ${entry.file} (${entry.reason}${entry.prNumber !== undefined ? `, PR #${entry.prNumber}` : ""})`,
      )
      .join("\n")}\n`,
  );
}
