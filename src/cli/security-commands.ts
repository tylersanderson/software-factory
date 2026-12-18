import readline from "node:readline/promises";
import { stdin, stdout as output } from "node:process";
import { loadConfig } from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { githubApiArgs, githubRepoTarget } from "../core/github.js";
import { getPrimaryCheckoutRoot, runCommand } from "../core/git.js";
import {
  LIFECYCLE_LABELS,
  loadIssueLifecycleInspection,
  transitionIssueLifecycle,
  type LifecycleLabel,
} from "../core/lifecycle.js";
import { writePrApprovalArtifact, type PrExceptionKind } from "../core/pr-approvals.js";
import { inspectPr, inspectPrMetadata, type PrInspection } from "../core/pr-inspection.js";
import { fetchPrMetadata } from "../core/pr-metadata.js";
import {
  assertVerificationPassed,
  runVerificationCommand,
  type VerificationExecution,
} from "../core/verification.js";
import { createPrWorktree, worktreeStatus } from "../core/worktree.js";
import { readWorktreeGitFile, worktreeGitFileMatches } from "../core/worktree-gitfile.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import { assertInteractiveTerminal, askOperator } from "./interactive.js";

function leadingBoundedEvidence(value: string, maxLength: number): string {
  const sanitized = sanitizeProcessOutput(value, Math.max(maxLength, value.length + 128));
  if (sanitized.length <= maxLength) return sanitized;
  return `${sanitized.slice(0, maxLength)}\n[truncated ${sanitized.length - maxLength} characters]`;
}

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function printInspectionHuman(inspection: PrInspection): void {
  process.stdout.write(
    `PR #${inspection.number}: ${sanitizeProcessOutput(inspection.title, 500)}\n` +
      `  Author: ${sanitizeProcessOutput(inspection.authorLogin ?? "unknown", 200)}\n` +
      `  Head: ${sanitizeProcessOutput(inspection.headRefName, 200)} ${inspection.headRefOid}\n` +
      `  Base: ${sanitizeProcessOutput(inspection.baseRefName, 200)} ${inspection.baseRefOid}\n` +
      `  Files: ${inspection.files.length}${inspection.filesIncomplete ? " (list incomplete)" : ""}\n` +
      `  Trusted author: ${inspection.trust.authorTrusted ? "yes" : "no"}\n` +
      `  Control plane: ${inspection.controlPlane.paths.length > 0 ? inspection.controlPlane.paths.map((item) => sanitizeProcessOutput(item, 300)).join(", ") : "none"}\n` +
      `  Risk: ${inspection.risk.effectiveHighRisk ? "high" : "not classified high"}\n` +
      `  Required exceptions: ${inspection.approval.requiredExceptions.join(", ") || "none"}\n` +
      `  Approval: ${inspection.approval.approved ? "satisfied" : "missing"}\n`,
  );
}

export function inspectPrCli(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const inspection = inspectPr(primaryRoot, parsePositive(input, "PR number"), config);
  if (json) printJson({ type: "software-factory.pr-inspection", ...inspection });
  else printInspectionHuman(inspection);
}

function parsePositive(input: string, field: string): number {
  const value = Number(input);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${field} must be a positive integer`);
  return value;
}

function printVerification(
  type: string,
  execution: VerificationExecution,
  extra: object,
  json: boolean,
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
      (execution.stderrTail ? `  stderr tail:\n${execution.stderrTail}\n` : ""),
  );
}

export function verifyPrCli(
  cwd: string,
  input: string,
  command: string | undefined,
  json: boolean,
): void {
  const prNumber = parsePositive(input, "PR number");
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
  const verificationCommand = command ?? config.verifyCommand;
  const gitFileBefore = readWorktreeGitFile(active.path);
  const execution = runVerificationCommand(config, active.path, verificationCommand, mode);
  if (!worktreeGitFileMatches(active.path, gitFileBefore)) {
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `PR #${prNumber} verification command altered the worktree .git metadata file in ${active.path}; the worktree is unsafe and its git evidence can no longer be trusted. Clean it with 'software-factory worktree clean ${prNumber}' and report the behavior rather than reusing it.`,
    );
  }
  const headAfterResult = runCommand("git", ["rev-parse", "HEAD"], active.path, {
    allowFailure: true,
  });
  const headAfter = headAfterResult.ok ? headAfterResult.stdout.trim() : undefined;
  const stableHead =
    headAfter !== undefined && headAfter.toLowerCase() === headBefore.toLowerCase();
  printVerification(
    command ? "software-factory.pr-command-result" : "software-factory.pr-verification",
    execution,
    {
      pr: {
        number: prNumber,
        path: active.path,
        headRefOid: metadata.headRefOid,
        baseRefOid: metadata.baseRefOid,
        worktreeHeadBefore: headBefore,
        ...(headAfter ? { worktreeHeadAfter: headAfter } : {}),
        stableHead,
      },
    },
    json,
  );
  if (!stableHead) {
    throw new FactoryError(
      "VERIFICATION_FAILED",
      `PR #${prNumber} verification command changed the worktree HEAD from ${headBefore} to ${headAfter ?? "an unreadable revision"}; verification evidence is not tied to a stable immutable revision`,
    );
  }
  assertVerificationPassed(execution, `PR #${prNumber} verification`);
}

export function verifyIssueWorktreeCli(cwd: string, input: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const status = worktreeStatus(cwd, input, "issue");
  if (!status.exists || !status.registered) {
    throw new Error(`issue worktree #${input} does not exist or is not registered`);
  }
  const execution = runVerificationCommand(config, status.path, config.verifyCommand, "host");
  printVerification(
    "software-factory.worktree-verification",
    execution,
    {
      issue: {
        number: parsePositive(input, "issue number"),
        path: status.path,
        ...(status.head ? { head: status.head } : {}),
      },
    },
    json,
  );
  assertVerificationPassed(execution, `issue worktree #${input} verification`);
}

function ghUserLogin(primaryRoot: string): string | undefined {
  const result = runCommand("gh", ["api", "user"], primaryRoot, { allowFailure: true });
  if (!result.ok) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as { login?: unknown };
    return typeof parsed.login === "string" ? parsed.login : undefined;
  } catch {
    return undefined;
  }
}

export async function approvePrCli(cwd: string, input: string): Promise<void> {
  assertInteractiveTerminal("PR approval");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const prNumber = parsePositive(input, "PR number");
  const metadata = fetchPrMetadata(primaryRoot, prNumber, config.provider.remote);
  const inspection = inspectPrMetadata(primaryRoot, metadata, config);
  printInspectionHuman(inspection);
  if (inspection.approval.requiredExceptions.length === 0) {
    process.stdout.write("No approval exceptions are required for this PR.\n");
    return;
  }
  const choices = inspection.approval.requiredExceptions;
  process.stdout.write(
    `Exception choices: ${choices.map((kind, index) => `${index + 1}=${kind}`).join(" ")}\n` +
      "Enter numbers separated by commas, 'all', or 'abort': ",
  );
  const rl = readline.createInterface({ input: stdin, output });
  const answer = (await rl.question("")).trim().toLowerCase();
  rl.close();
  if (answer === "abort" || answer === "a" || answer === "") {
    throw new Error("PR approval aborted by operator");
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
      throw new Error("invalid exception selection");
    }
  }
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) throw new Error("unable to resolve safe repository identity for approval");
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

export function inspectIssueCli(cwd: string, inputValue: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const inspection = loadIssueLifecycleInspection(
    primaryRoot,
    parsePositive(inputValue, "issue number"),
    config,
  );
  if (json) {
    printJson({ type: "software-factory.issue-inspection", ...inspection });
    return;
  }
  process.stdout.write(
    `Issue #${inspection.issue.number}: ${sanitizeProcessOutput(inspection.issue.title, 500)}\n` +
      `  Lifecycle: ${inspection.lifecycleState ?? "invalid/none"}\n` +
      `  Implementation allowed: ${inspection.implementationAllowed ? "yes" : "no"}\n` +
      `  Ready actor: ${inspection.readyActor ?? "unknown"}${config.security.readyApprovers.length === 0 ? " (actor provenance optional)" : ""}\n` +
      (inspection.problems.length
        ? `  Problems:\n${inspection.problems.map((item) => `  - ${item}`).join("\n")}\n`
        : ""),
  );
}

export async function markIssueReadyCli(cwd: string, inputValue: string): Promise<void> {
  assertInteractiveTerminal("marking an issue ready");
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositive(inputValue, "issue number");
  const inspection = loadIssueLifecycleInspection(primaryRoot, issueNumber, config);
  if (inspection.lifecycleState !== "spec:draft") {
    throw new Error(
      `issue #${issueNumber} is in lifecycle state '${inspection.lifecycleState ?? "invalid/none"}', not spec:draft`,
    );
  }
  const body = inspection.issue.body
    ? leadingBoundedEvidence(inspection.issue.body, 6000)
    : "(issue body unavailable or empty; open the issue in GitHub and review it before confirming)";
  process.stdout.write(
    `Confirm human approval for implementation of issue #${issueNumber}: ${sanitizeProcessOutput(inspection.issue.title, 500)}\n` +
      `--- issue body evidence (untrusted text, bounded display) ---\n${body}\n--- end issue body evidence ---\n`,
  );
  const answer = await askOperator("Type 'ready' after reviewing the complete specification: ");
  if (answer.toLowerCase() !== "ready") throw new Error("operator did not confirm readiness");
  const result = transitionIssueLifecycle(primaryRoot, issueNumber, "factory:ready", config);
  process.stdout.write(
    `Issue #${issueNumber} marked factory:ready (removed: ${result.removed.join(", ") || "none"})\n`,
  );
}

export function transitionIssueCli(
  cwd: string,
  inputValue: string,
  target: string | undefined,
  json: boolean,
): void {
  if (!target || !(LIFECYCLE_LABELS as readonly string[]).includes(target)) {
    throw new Error(`--to must be one of: ${LIFECYCLE_LABELS.join(", ")}`);
  }
  if (target === "spec:draft" || target === "factory:ready") {
    throw new Error(
      "use the interactive specification lifecycle command for human readiness approval",
    );
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber = parsePositive(inputValue, "issue number");
  const result = transitionIssueLifecycle(
    primaryRoot,
    issueNumber,
    target as LifecycleLabel,
    config,
  );
  const payload = {
    type: "software-factory.issue-transition",
    issue: { number: issueNumber },
    ...result,
  };
  if (json) printJson(payload);
  else process.stdout.write(`Issue #${issueNumber} transitioned to ${target}\n`);
}

export function applyPrRiskLabelCli(cwd: string, inputValue: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const prNumber = parsePositive(inputValue, "PR number");
  const inspection = inspectPr(primaryRoot, prNumber, config);
  let applied = false;
  if (inspection.risk.effectiveHighRisk) {
    const args = githubApiArgs(primaryRoot, config.provider.remote, `issues/${prNumber}/labels`);
    if (!args) throw new Error("unable to resolve safe GitHub repository target");
    const result = runCommand(
      "gh",
      ["api", ...args, "--method", "POST", "--field", `labels[]=${config.risk.label}`],
      primaryRoot,
      { allowFailure: true },
    );
    if (!result.ok)
      throw new Error(`unable to apply risk label '${config.risk.label}' to PR #${prNumber}`);
    applied = true;
  }
  const payload = {
    type: "software-factory.pr-risk-label",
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
