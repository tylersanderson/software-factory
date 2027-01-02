import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AUDIT_LOG_RELATIVE_PATH, verifyAuditChain } from "../../src/core/audit.js";
import { readVerifiedAuditEntries } from "../../src/core/audit-analysis.js";
import { sentinelPathFor } from "../../src/core/workflow-sentinels.js";
import { expectCliFailure, expectCliSuccess, parseCliJson, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const NODE = process.execPath;

function repo(): string {
  const dir = createGitRepo();
  writeFactoryConfig(dir);
  return dir;
}

function writeWorkflow(dir: string, steps: Record<string, unknown>[]): string {
  mkdirSync(path.join(dir, ".factory"), { recursive: true });
  const file = path.join(dir, ".factory", "workflow.json");
  writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, steps }, null, 2)}\n`);
  return file;
}

function runWorkflow(dir: string, extra: string[] = []) {
  return runCli(["workflow", "run", ...extra], dir);
}

describe("workflow validate", () => {
  test("accepts a valid file and reports problems for an invalid one", () => {
    const dir = repo();
    writeWorkflow(dir, [
      { id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"], emitsSentinel: true },
      {
        id: "impl",
        type: "agent",
        command: [NODE, "-e", "process.exit(0)"],
        requiresSentinel: "gate",
      },
    ]);
    const ok = runCli(["workflow", "validate", "--json"], dir);
    const payload = parseCliJson<{
      type: string;
      valid: boolean;
      steps: string[];
      problems: string[];
    }>(ok);
    expect(payload.type).toBe("sfactory.workflow-validate");
    expect(payload.valid).toBe(true);
    expect(payload.steps).toEqual(["gate", "impl"]);

    const badDir = repo();
    writeWorkflow(badDir, [
      { id: "a", type: "agent", command: ["x"], emitsSentinel: true, onFail: "ghost" },
    ]);
    const bad = runCli(["workflow", "validate"], badDir);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("Workflow invalid");
    expect(bad.stdout).toContain("emitsSentinel");
    expect(bad.stdout).toContain("onFail targets unknown step");
  });
});

describe("workflow run", () => {
  test("passes with exit 0, writes a guard sentinel, and records hash-chained audit entries", () => {
    const dir = repo();
    writeWorkflow(dir, [
      {
        id: "gate",
        type: "guard",
        command: [NODE, "-e", "process.exit(0)"],
        emitsSentinel: true,
        onSuccess: "impl",
      },
      {
        id: "impl",
        type: "agent",
        command: [
          NODE,
          "-e",
          'process.stdout.write(JSON.stringify({status:"ok",usage:{model:"m",inputTokens:3,outputTokens:4,costUsd:0.01}}))',
        ],
        requiresSentinel: "gate",
        handoffSchema: {
          type: "object",
          required: ["status"],
          properties: { status: { enum: ["ok"] } },
        },
      },
    ]);
    const result = runWorkflow(dir, ["--issue", "5", "--run-id", "run-pass"]);
    expectCliSuccess(result);
    expect(result.stdout).toContain("pass");
    expect(existsSync(sentinelPathFor(dir, "run-pass", "gate"))).toBe(true);

    verifyAuditChain(dir);
    const entries = readVerifiedAuditEntries(dir).filter((entry) => entry.runId === "run-pass");
    expect(entries.map((entry) => entry.step)).toEqual(["gate", "impl"]);
    expect(entries.map((entry) => entry.outcome)).toEqual(["pass", "pass"]);
    expect(entries.map((entry) => entry.attempt)).toEqual(["first-pass", "first-pass"]);
    expect(entries[1]?.inputTokens).toBe(3);
    expect(entries[1]?.usageUnavailable).toBeUndefined();
    expect(entries[1]?.issueNumber).toBe(5);
    for (const entry of entries) {
      expect(entry.inputHash).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.outputHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const raw = readFileSync(path.join(dir, AUDIT_LOG_RELATIVE_PATH), "utf8");
    expect(raw).not.toContain("status");
    expect(raw).not.toContain("process.exit");
  });

  test("exits 1 on a failing step without onFail", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "boom", type: "guard", command: [NODE, "-e", "process.exit(3)"] }]);
    const result = runWorkflow(dir);
    expect(result.status).toBe(1);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[0]?.outcome).toBe("fail_workflow");
    expect(entries[0]?.exitCode).toBe(3);
    expect(entries[0]?.detailCode).toBe("STEP_NONZERO_EXIT");
  });

  test("reruns a failing step up to maxReruns with accurate attempt labels", () => {
    const dir = repo();
    const counter = path.join(dir, "count.txt");
    const script = [
      'const fs=require("node:fs");',
      `const n=(fs.existsSync(${JSON.stringify(counter)})?Number(fs.readFileSync(${JSON.stringify(counter)},"utf8")):0)+1;`,
      `fs.writeFileSync(${JSON.stringify(counter)},String(n));`,
      "process.exit(n<2?1:0);",
    ].join("");
    writeWorkflow(dir, [
      { id: "flaky", type: "guard", command: [NODE, "-e", script], maxReruns: 2 },
    ]);
    const result = runWorkflow(dir);
    expectCliSuccess(result);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries.map((entry) => entry.attempt)).toEqual(["first-pass", "rerun"]);
    expect(entries.map((entry) => entry.outcome)).toEqual(["fail_workflow", "pass"]);
  });

  test("fails closed with exit 1 when a required sentinel is missing", () => {
    const dir = repo();
    writeWorkflow(dir, [
      {
        id: "impl",
        type: "agent",
        command: [NODE, "-e", "process.exit(0)"],
        requiresSentinel: "gate",
      },
      { id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"], emitsSentinel: true },
    ]);
    const result = runWorkflow(dir, ["--run-id", "run-sentinel"]);
    expect(result.status).toBe(1);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[0]?.detailCode).toBe("SENTINEL_REFUSED");
    // The agent step never executed and the guard step never ran.
    expect(entries.some((entry) => entry.step === "gate")).toBe(false);
  });

  test("fails closed with exit 1 on invalid handoff output", () => {
    const dir = repo();
    writeWorkflow(dir, [
      {
        id: "impl",
        type: "agent",
        command: [NODE, "-e", 'process.stdout.write(JSON.stringify({status:"bad"}))'],
        handoffSchema: {
          type: "object",
          required: ["status"],
          properties: { status: { enum: ["ok"] } },
        },
      },
    ]);
    const result = runWorkflow(dir);
    expect(result.status).toBe(1);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[0]?.detailCode).toBe("HANDOFF_INVALID");
  });

  test("propagates SFACTORY_READ_ONLY=1 only to read-only steps", () => {
    const dir = repo();
    const assertReadOnly = 'process.exit(process.env.SFACTORY_READ_ONLY==="1"?0:9)';
    const assertNotReadOnly = "process.exit(process.env.SFACTORY_READ_ONLY===undefined?0:9)";
    writeWorkflow(dir, [
      {
        id: "ro",
        type: "agent",
        command: [NODE, "-e", assertReadOnly],
        permissions: "read-only",
        onSuccess: "rw",
      },
      { id: "rw", type: "agent", command: [NODE, "-e", assertNotReadOnly] },
    ]);
    expectCliSuccess(runWorkflow(dir));
  });

  test("punches out with exit 2 when a human step is reached", () => {
    const dir = repo();
    writeWorkflow(dir, [
      {
        id: "gate",
        type: "guard",
        command: [NODE, "-e", "process.exit(0)"],
        onSuccess: "decide",
      },
      { id: "decide", type: "human", note: "choose the rollout plan" },
    ]);
    const result = runWorkflow(dir, ["--run-id", "run-human", "--json"]);
    expect(result.status).toBe(2);
    const payload = JSON.parse(result.stdout) as {
      type: string;
      outcome: string;
      exitCode: number;
      executions: { step: string; outcome: string }[];
    };
    expect(payload.type).toBe("sfactory.workflow-run");
    expect(payload.outcome).toBe("punch_to_human");
    expect(payload.exitCode).toBe(2);
    expect(payload.executions.map((entry) => entry.outcome)).toEqual(["pass", "punch_to_human"]);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[1]?.stepType).toBe("human");
    expect(entries[1]?.outcome).toBe("punch_to_human");
  });

  test("dry run validates without executing steps, sentinels, or audit entries", () => {
    const dir = repo();
    writeWorkflow(dir, [
      { id: "gate", type: "guard", command: [NODE, "-e", "process.exit(1)"], emitsSentinel: true },
    ]);
    const result = runWorkflow(dir, ["--dry-run", "--run-id", "run-dry"]);
    expectCliSuccess(result);
    expect(result.stdout).toContain("dry run");
    expect(existsSync(sentinelPathFor(dir, "run-dry", "gate"))).toBe(false);
    expect(readVerifiedAuditEntries(dir)).toEqual([]);
  });

  test("records usageUnavailable for agent steps without reported usage", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "impl", type: "agent", command: [NODE, "-e", "process.exit(0)"] }]);
    expectCliSuccess(runWorkflow(dir, ["--run-id", "run-usage"]));
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[0]?.usageUnavailable).toBe(true);
    expect(entries[0]?.model).toBeUndefined();
  });

  test("rejects an unapproved agent model before running anything", () => {
    const dir = repo();
    writeFactoryConfig(dir, { security: { approvedModels: ["gpt-5"] } });
    writeWorkflow(dir, [
      { id: "impl", type: "agent", command: [NODE, "-e", "process.exit(0)"], model: "other" },
    ]);
    expectCliFailure(runWorkflow(dir), "INVALID_INPUT");
  });

  test("--intentional-failure tags the run result and every audit entry", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"] }]);
    const result = runWorkflow(dir, ["--run-id", "run-red", "--intentional-failure", "--json"]);
    expectCliSuccess(result);
    const payload = JSON.parse(result.stdout) as { intentionalFailure?: boolean };
    expect(payload.intentionalFailure).toBe(true);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.intentionalFailure).toBe(true);
    }
  });

  test("runs without --intentional-failure report intentionalFailure false", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"] }]);
    const result = runWorkflow(dir, ["--run-id", "run-plain", "--json"]);
    expectCliSuccess(result);
    const payload = JSON.parse(result.stdout) as { intentionalFailure?: boolean };
    expect(payload.intentionalFailure).toBe(false);
    const entries = readVerifiedAuditEntries(dir);
    for (const entry of entries) {
      expect(entry.intentionalFailure).not.toBe(true);
    }
  });

  test("audit report separates intentional failures from accidental failures", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"] }]);
    expectCliSuccess(runWorkflow(dir, ["--run-id", "run-green"]));
    writeWorkflow(dir, [{ id: "gate", type: "guard", command: [NODE, "-e", "process.exit(7)"] }]);
    const red = runWorkflow(dir, ["--run-id", "run-red", "--intentional-failure"]);
    expect(red.status).toBe(1);

    const report = parseCliJson<{
      report: {
        runs: {
          total: number;
          passed: number;
          intentionalFailures: number;
          accidentalFailures: number;
        };
        rates: { headline: number | null; clean: number | null };
      };
    }>(runCli(["audit", "report", "--json"], dir)).report;
    expect(report.runs.total).toBe(2);
    expect(report.runs.passed).toBe(1);
    expect(report.runs.intentionalFailures).toBe(1);
    expect(report.runs.accidentalFailures).toBe(0);
    // Headline counts the intentional failure; the clean rate excludes it.
    expect(report.rates.headline).toBe(0.5);
    expect(report.rates.clean).toBe(1);
  });

  test("audit trace renders a recorded workflow run", () => {
    const dir = repo();
    writeWorkflow(dir, [{ id: "gate", type: "guard", command: [NODE, "-e", "process.exit(0)"] }]);
    expectCliSuccess(runWorkflow(dir, ["--run-id", "run-trace"]));
    const trace = runCli(["audit", "trace", "run-trace"], dir);
    expectCliSuccess(trace);
    expect(trace.stdout).toContain("gate");
    expect(trace.stdout).toContain("pass");
  });
});
