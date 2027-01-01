import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  appendAuditEntry,
  AUDIT_LOG_RELATIVE_PATH,
  type AuditEntry,
  type AuditEntryInput,
} from "../../src/core/audit.js";
import {
  buildAuditReport,
  formatAuditReportMarkdown,
  readVerifiedAuditEntries,
  traceAuditRun,
} from "../../src/core/audit-analysis.js";
import { FactoryError } from "../../src/core/errors.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function root(): string {
  const dir = makeTempDir();
  mkdirSync(path.join(dir, ".factory"), { recursive: true });
  return dir;
}

function input(runId: string, overrides: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    runId,
    step: "implement",
    stepType: "agent",
    attempt: "first-pass",
    outcome: "pass",
    intentionalFailure: false,
    exitCode: 0,
    ...overrides,
  };
}

function entries(rootDir: string): AuditEntry[] {
  return readFileSync(path.join(rootDir, AUDIT_LOG_RELATIVE_PATH), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AuditEntry);
}

function corrupt(rootDir: string): void {
  const file = path.join(rootDir, AUDIT_LOG_RELATIVE_PATH);
  const raw = readFileSync(file, "utf8");
  const middle = Math.floor(raw.length / 2);
  writeFileSync(file, `${raw.slice(0, middle)}x${raw.slice(middle + 1)}`);
}

describe("readVerifiedAuditEntries", () => {
  test("returns [] for a missing or empty log and parsed entries otherwise", () => {
    const dir = root();
    expect(readVerifiedAuditEntries(dir)).toEqual([]);
    appendAuditEntry(dir, input("run-1"));
    appendAuditEntry(dir, input("run-1", { step: "verify", stepType: "guard", attempt: "rerun" }));
    expect(readVerifiedAuditEntries(dir)).toHaveLength(2);
  });

  test("fails closed on a tampered log instead of analyzing it", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-1"));
    corrupt(dir);
    expect(() => readVerifiedAuditEntries(dir)).toThrowError(FactoryError);
    try {
      readVerifiedAuditEntries(dir);
    } catch (error) {
      expect((error as FactoryError).code).toBe("AUDIT_CORRUPT");
    }
  });
});

describe("traceAuditRun", () => {
  test("rejects an absent run-id and unknown run-ids with INVALID_INPUT", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-1"));
    expect(() => traceAuditRun(dir, "")).toThrowError(/non-empty <run-id>/);
    try {
      traceAuditRun(dir, "missing-run");
      expect.unreachable("expected INVALID_INPUT");
    } catch (error) {
      expect((error as FactoryError).code).toBe("INVALID_INPUT");
    }
  });

  test("orders steps and marks the earliest fail_workflow as the origin failure", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-1", { step: "spec" }));
    appendAuditEntry(
      dir,
      input("run-1", {
        step: "verify",
        outcome: "fail_workflow",
        exitCode: 1,
        detailCode: "VERIFY_FAILED",
      }),
    );
    appendAuditEntry(dir, input("run-1", { step: "repair", attempt: "rerun" }));
    appendAuditEntry(
      dir,
      input("run-1", { step: "verify", outcome: "fail_workflow", exitCode: 1, attempt: "rerun" }),
    );
    appendAuditEntry(dir, input("other-run", { step: "unrelated", outcome: "fail_workflow" }));

    const trace = traceAuditRun(dir, "run-1");
    expect(trace.steps.map((step) => step.seq)).toEqual([1, 2, 3, 4]);
    expect(trace.originFailure?.seq).toBe(2);
    expect(trace.originFailure?.step).toBe("verify");
    expect(trace.originFailure?.detailCode).toBe("VERIFY_FAILED");
    expect(trace.downstreamFailures).toBe(1);
  });

  test("reports a run with no failures as having no origin failure", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-1"));
    const trace = traceAuditRun(dir, "run-1");
    expect(trace.originFailure).toBeUndefined();
    expect(trace.downstreamFailures).toBe(0);
  });

  test("summarizes agent usage honestly and omits non-agent usage", () => {
    const dir = root();
    appendAuditEntry(
      dir,
      input("run-1", { inputTokens: 100, outputTokens: 40, costUsd: 0.02, model: "m" }),
    );
    appendAuditEntry(dir, input("run-1", { step: "guard-check", stepType: "guard" }));
    appendAuditEntry(dir, input("run-1", { step: "other-agent", usageUnavailable: true }));
    const trace = traceAuditRun(dir, "run-1");
    const guard = trace.steps[1]!;
    expect(guard.inputTokens).toBeUndefined();
    expect(guard.model).toBeUndefined();
    expect(trace.usage.inputTokens).toBe(100);
    expect(trace.usage.outputTokens).toBe(40);
    expect(trace.usage.costUsd).toBeCloseTo(0.02);
    expect(trace.usage.recordedSteps).toBe(1);
    // guard steps are not counted; only agent steps lacking usage are.
    expect(trace.usage.unavailableSteps).toBe(1);
  });
});

describe("buildAuditReport", () => {
  test("excludes pending punch_to_human runs from the completed denominator", () => {
    const dir = root();
    appendAuditEntry(dir, input("passed-run"));
    appendAuditEntry(dir, input("failed-run", { outcome: "fail_workflow", exitCode: 1 }));
    appendAuditEntry(dir, input("pending-run", { outcome: "punch_to_human", exitCode: 1 }));
    const report = buildAuditReport(entries(dir));
    expect(report.runs.total).toBe(3);
    expect(report.runs.pending).toBe(1);
    expect(report.runs.completed).toBe(2);
    expect(report.rates.headline).toBeCloseTo(0.5);
  });

  test("separates intentional failures from the clean rate denominator", () => {
    const dir = root();
    appendAuditEntry(dir, input("passed-run"));
    appendAuditEntry(dir, input("accidental-run", { outcome: "fail_workflow", exitCode: 1 }));
    appendAuditEntry(
      dir,
      input("intentional-run", {
        outcome: "fail_workflow",
        exitCode: 1,
        intentionalFailure: true,
      }),
    );
    const report = buildAuditReport(entries(dir));
    expect(report.runs.intentionalFailures).toBe(1);
    expect(report.runs.accidentalFailures).toBe(1);
    // clean rate excludes the intentional failure: 1 / (1 + 1) = 0.5
    expect(report.rates.clean).toBeCloseTo(0.5);
    // headline counts all completed: 1 / 3
    expect(report.rates.headline).toBeCloseTo(1 / 3);
  });

  test("reports null rates when denominators are zero", () => {
    const dir = root();
    appendAuditEntry(dir, input("pending-run", { outcome: "punch_to_human", exitCode: 1 }));
    const report = buildAuditReport(entries(dir));
    expect(report.rates.headline).toBeNull();
    expect(report.rates.clean).toBeNull();
    expect(buildAuditReport([]).rates).toEqual({ headline: null, clean: null });
  });

  test("tracks first-pass vs rerun metrics per step", () => {
    const dir = root();
    appendAuditEntry(
      dir,
      input("run-1", { step: "verify", outcome: "fail_workflow", exitCode: 1 }),
    );
    appendAuditEntry(dir, input("run-1", { step: "verify", attempt: "rerun" }));
    appendAuditEntry(dir, input("run-2", { step: "verify" }));
    const report = buildAuditReport(entries(dir));
    const verify = report.steps.find((step) => step.step === "verify")!;
    expect(verify.firstPass).toEqual({
      steps: 2,
      passes: 1,
      workflowFailures: 1,
      punchesToHuman: 0,
    });
    expect(verify.rerun).toEqual({ steps: 1, passes: 1, workflowFailures: 0, punchesToHuman: 0 });
  });

  test("produces a deterministic chronological trend and honest usage totals", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-a", { inputTokens: 10, outputTokens: 5, costUsd: 0.001 }));
    appendAuditEntry(dir, input("run-b", { outcome: "fail_workflow", exitCode: 1 }));
    const first = buildAuditReport(entries(dir));
    const second = buildAuditReport(entries(dir));
    expect(first).toEqual(second);
    expect(first.trend.map((run) => run.runId)).toEqual(["run-a", "run-b"]);
    expect(first.usage.inputTokens).toBe(10);
    expect(first.usage.unavailableSteps).toBe(1);
  });
});

describe("formatAuditReportMarkdown", () => {
  test("renders sections and sanitizes log-derived strings", () => {
    const dir = root();
    appendAuditEntry(dir, input("run-\u001b[31mevil|x", { step: "impl" }));
    const markdown = formatAuditReportMarkdown(buildAuditReport(entries(dir)));
    expect(markdown).toContain("# sfactory audit report");
    expect(markdown).toContain("## Per-step metrics");
    expect(markdown).toContain("## Run trend");
    expect(markdown).not.toContain("\u001b[31m");
    expect(markdown).not.toContain("evil|x");
    expect(markdown).toContain("evil\\|x");
  });
});
