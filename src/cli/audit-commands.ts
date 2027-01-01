import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  appendAuditEntry,
  verifyAuditChain,
  type AuditEntryInput,
  type AuditOutcome,
  type AuditStepType,
} from "../core/audit.js";
import {
  buildAuditReport,
  formatAuditReportMarkdown,
  readVerifiedAuditEntries,
  traceAuditRun,
} from "../core/audit-analysis.js";
import { assertApprovedModel, loadConfig } from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { ensureNoSymlinkPath } from "../core/fs-safety.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { parsePositiveInteger } from "../core/number.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";

const PROTECTED_FACTORY_STORES = [
  "approvals",
  "escalations",
  "reviews",
  "audit",
  "issue-ownership",
  "sentinels",
] as const;

const AUDIT_STEP_TYPE_VALUES: ReadonlySet<AuditStepType> = new Set(["agent", "guard", "human"]);
const AUDIT_ATTEMPT_VALUES: ReadonlySet<AuditEntryInput["attempt"]> = new Set([
  "first-pass",
  "rerun",
]);
const AUDIT_OUTCOME_VALUES: ReadonlySet<AuditOutcome> = new Set([
  "pass",
  "fail_workflow",
  "punch_to_human",
]);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DETAIL_CODE = /^[A-Z0-9_]{1,100}$/;

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function safe(value: string, max = 300): string {
  return sanitizeProcessOutput(value, max);
}

export function auditVerifyCli(cwd: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const result = verifyAuditChain(primaryRoot);
  if (json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.audit-verify`, ...result });
    return;
  }
  if (result.entries === 0) {
    process.stdout.write(
      "Audit log verified: no log present at .factory/audit/audit.jsonl (0 entries; a missing or empty log is cleanly valid).\n",
    );
    return;
  }
  process.stdout.write(
    `Audit log verified: ${result.entries} entries, last seq ${result.lastSeq}, last hash ${result.lastHash}\n`,
  );
}

export function auditTraceCli(cwd: string, runId: string | undefined, json: boolean): void {
  if (runId === undefined || runId.length === 0) {
    throw new FactoryError("INVALID_INPUT", "audit trace requires a <run-id> argument");
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const trace = traceAuditRun(primaryRoot, runId);
  if (json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.audit-trace`, ...trace });
    return;
  }
  process.stdout.write(`Audit run ${safe(trace.runId)}: ${trace.steps.length} step(s)\n`);
  for (const step of trace.steps) {
    const detail = step.detailCode !== undefined ? ` [${step.detailCode}]` : "";
    const exit = step.exitCode !== null ? ` exit=${step.exitCode}` : "";
    const usage =
      step.stepType === "agent"
        ? step.usageUnavailable === true
          ? " usage=unavailable"
          : step.inputTokens !== undefined ||
              step.outputTokens !== undefined ||
              step.costUsd !== undefined
            ? ` usage=${step.inputTokens ?? 0}in/${step.outputTokens ?? 0}out` +
              (step.costUsd !== undefined ? ` $${step.costUsd}` : "") +
              (step.model !== undefined ? ` ${safe(step.model, 200)}` : "")
            : " usage=unavailable"
        : "";
    process.stdout.write(
      `  seq ${step.seq} ${safe(step.step)} (${step.stepType}, ${step.attempt}): ${step.outcome}${exit}${detail}${usage}\n`,
    );
  }
  process.stdout.write(
    trace.originFailure
      ? `Origin failure: seq ${trace.originFailure.seq} step ${safe(trace.originFailure.step)}${
          trace.originFailure.detailCode !== undefined ? ` [${trace.originFailure.detailCode}]` : ""
        } (downstream failures: ${trace.downstreamFailures})\n`
      : "Origin failure: none\n",
  );
  process.stdout.write(
    `Usage totals: ${trace.usage.inputTokens} input tokens, ${trace.usage.outputTokens} output tokens, $${trace.usage.costUsd.toFixed(4)} recorded over ${trace.usage.recordedSteps} agent step(s); ${trace.usage.unavailableSteps} agent step(s) with unavailable usage\n`,
  );
}

function resolveReportOutputPath(primaryRoot: string, cwd: string, outputArg: string): string {
  const resolved = path.resolve(cwd, outputArg);
  const factoryRoot = path.join(primaryRoot, ".factory");
  if (resolved === factoryRoot || resolved.startsWith(`${factoryRoot}${path.sep}`)) {
    const store = PROTECTED_FACTORY_STORES.find(
      (name) =>
        resolved === path.join(factoryRoot, name) ||
        resolved.startsWith(`${path.join(factoryRoot, name)}${path.sep}`),
    );
    throw new FactoryError(
      "INVALID_INPUT",
      store !== undefined
        ? `refusing to write audit report into protected store .factory/${store}`
        : "refusing to write audit report into protected .factory/ state",
    );
  }
  const anchor = path.parse(resolved).root;
  ensureNoSymlinkPath(anchor, path.relative(anchor, resolved));
  return resolved;
}

export function auditReportCli(
  cwd: string,
  options: { format?: string; output?: string; json: boolean },
): void {
  const format = options.format ?? "md";
  if (format !== "md" && format !== "json") {
    throw new FactoryError("CLI_USAGE", `invalid --format value '${format}'; expected md or json`);
  }
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const report = buildAuditReport(readVerifiedAuditEntries(primaryRoot));
  const rendered =
    format === "json"
      ? `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.audit-report`, report }, null, 2)}\n`
      : formatAuditReportMarkdown(report);
  if (options.output !== undefined) {
    const target = resolveReportOutputPath(primaryRoot, cwd, options.output);
    writeFileSync(target, rendered, { mode: 0o600 });
    if (options.json) {
      printJson({ type: `${JSON_TYPE_PREFIX}.audit-report`, outputPath: target, report });
    } else {
      process.stdout.write(`Audit report written: ${target}\n`);
    }
    return;
  }
  if (options.json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.audit-report`, report });
    return;
  }
  process.stdout.write(rendered.endsWith("\n") ? rendered : `${rendered}\n`);
}

export interface AuditRecordFlags {
  runId?: string;
  step?: string;
  stepType?: string;
  outcome?: string;
  attempt?: string;
  intentionalFailure?: boolean;
  exitCode?: string;
  issue?: string;
  pr?: string;
  inputHash?: string;
  outputHash?: string;
  detailCode?: string;
  model?: string;
  inputTokens?: string;
  outputTokens?: string;
  costUsd?: string;
  usageUnavailable?: boolean;
}

function requiredFlag(value: string | undefined, flag: string): string {
  if (value === undefined || value.length === 0) {
    throw new FactoryError("CLI_USAGE", `audit record requires ${flag} <value>`);
  }
  return value;
}

function enumFlag<T extends string>(value: string, flag: string, allowed: ReadonlySet<T>): T {
  if (!allowed.has(value as T)) {
    throw new FactoryError(
      "CLI_USAGE",
      `invalid ${flag} value '${value}'; expected ${[...allowed].join("|")}`,
    );
  }
  return value as T;
}

function nonNegativeNumberFlag(value: string, flag: string): number {
  if (!/^\d+(\.\d+)?$/.test(value)) {
    throw new FactoryError("CLI_USAGE", `${flag} requires a non-negative number`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new FactoryError("CLI_USAGE", `${flag} requires a non-negative number`);
  }
  return parsed;
}

export function auditRecordCli(cwd: string, flags: AuditRecordFlags, json: boolean): void {
  const runId = requiredFlag(flags.runId, "--run-id");
  const step = requiredFlag(flags.step, "--step");
  const stepType = enumFlag<AuditStepType>(
    requiredFlag(flags.stepType, "--step-type"),
    "--step-type",
    AUDIT_STEP_TYPE_VALUES,
  );
  const outcome = enumFlag<AuditOutcome>(
    requiredFlag(flags.outcome, "--outcome"),
    "--outcome",
    AUDIT_OUTCOME_VALUES,
  );
  const attempt = enumFlag<AuditEntryInput["attempt"]>(
    flags.attempt ?? "first-pass",
    "--attempt",
    AUDIT_ATTEMPT_VALUES,
  );
  for (const [flag, value] of [
    ["--input-hash", flags.inputHash],
    ["--output-hash", flags.outputHash],
  ] as const) {
    if (value !== undefined && !SHA256_HEX.test(value)) {
      throw new FactoryError("CLI_USAGE", `${flag} requires a 64-character sha256 hex digest`);
    }
  }
  if (flags.detailCode !== undefined && !DETAIL_CODE.test(flags.detailCode)) {
    throw new FactoryError(
      "CLI_USAGE",
      "--detail-code requires 1-100 uppercase letters, digits, or underscores",
    );
  }
  if (flags.exitCode !== undefined && !/^\d+$/.test(flags.exitCode)) {
    throw new FactoryError("CLI_USAGE", "--exit-code requires a non-negative integer");
  }
  const exitCode = flags.exitCode !== undefined ? Number(flags.exitCode) : null;
  const usageFlagsPresent =
    flags.model !== undefined ||
    flags.inputTokens !== undefined ||
    flags.outputTokens !== undefined ||
    flags.costUsd !== undefined ||
    flags.usageUnavailable === true;
  if (usageFlagsPresent && stepType !== "agent") {
    throw new FactoryError(
      "CLI_USAGE",
      "--model, --input-tokens, --output-tokens, --cost-usd, and --usage-unavailable are only permitted with --step-type agent",
    );
  }
  if (
    flags.usageUnavailable === true &&
    (flags.inputTokens !== undefined ||
      flags.outputTokens !== undefined ||
      flags.costUsd !== undefined)
  ) {
    throw new FactoryError(
      "CLI_USAGE",
      "--usage-unavailable cannot be combined with --input-tokens, --output-tokens, or --cost-usd",
    );
  }
  const input: AuditEntryInput = {
    runId,
    step,
    stepType,
    attempt,
    outcome,
    intentionalFailure: flags.intentionalFailure === true,
    exitCode,
    ...(flags.issue !== undefined
      ? { issueNumber: parsePositiveInteger(flags.issue, "--issue", "CLI_USAGE") }
      : {}),
    ...(flags.pr !== undefined
      ? { prNumber: parsePositiveInteger(flags.pr, "--pr", "CLI_USAGE") }
      : {}),
    ...(flags.inputHash !== undefined ? { inputHash: flags.inputHash } : {}),
    ...(flags.outputHash !== undefined ? { outputHash: flags.outputHash } : {}),
    ...(flags.detailCode !== undefined ? { detailCode: flags.detailCode } : {}),
    ...(flags.model !== undefined ? { model: flags.model } : {}),
    ...(flags.inputTokens !== undefined
      ? { inputTokens: nonNegativeNumberFlag(flags.inputTokens, "--input-tokens") }
      : {}),
    ...(flags.outputTokens !== undefined
      ? { outputTokens: nonNegativeNumberFlag(flags.outputTokens, "--output-tokens") }
      : {}),
    ...(flags.costUsd !== undefined
      ? { costUsd: nonNegativeNumberFlag(flags.costUsd, "--cost-usd") }
      : {}),
    ...(flags.usageUnavailable === true ? { usageUnavailable: true } : {}),
  };
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  if (stepType === "agent") assertApprovedModel(loadConfig(primaryRoot), input.model);
  const entry = appendAuditEntry(primaryRoot, input);
  if (json) {
    printJson({ type: `${JSON_TYPE_PREFIX}.audit-record`, entry });
    return;
  }
  process.stdout.write(
    `Audit entry recorded: seq ${entry.seq} hash ${entry.entryHash} (run ${safe(entry.runId)}, step ${safe(entry.step)}, ${entry.outcome})\n`,
  );
}
