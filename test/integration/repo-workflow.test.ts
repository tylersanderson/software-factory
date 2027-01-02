import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { readVerifiedAuditEntries } from "../../src/core/audit-analysis.js";
import { sentinelPathFor } from "../../src/core/workflow-sentinels.js";
import { expectCliSuccess, parseCliJson, runCli, type CliResult } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const NODE = process.execPath;
const REPO_ROOT = process.cwd();
// Loaded from the committed repo config so tests track approved model policy changes.
const APPROVED_MODELS: string[] = (
  JSON.parse(readFileSync(path.join(REPO_ROOT, ".factory", "config.json"), "utf8")) as {
    security: { approvedModels: string[] };
  }
).security.approvedModels;

const INJECTED_ENV = [
  "SFACTORY_WORKFLOW_AGENT_COMMAND",
  "SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND",
  "SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND",
  "SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND",
  "SFACTORY_WORKFLOW_PR",
] as const;

/** Copies the committed workflow file and step scripts into a fixture repo. */
function repo(): string {
  const dir = createGitRepo();
  writeFactoryConfig(dir, { security: { approvedModels: APPROVED_MODELS } });
  cpSync(
    path.join(REPO_ROOT, ".factory", "workflow.json"),
    path.join(dir, ".factory", "workflow.json"),
  );
  cpSync(path.join(REPO_ROOT, "scripts", "workflow"), path.join(dir, "scripts", "workflow"), {
    recursive: true,
  });
  return dir;
}

function runWorkflow(
  dir: string,
  extra: string[] = [],
  env: Record<string, string> = {},
): CliResult {
  const saved = new Map<string, string | undefined>();
  for (const key of INJECTED_ENV) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  try {
    Object.assign(process.env, env);
    return runCli(["workflow", "run", ...extra], dir);
  } finally {
    for (const key of INJECTED_ENV) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function argv(command: string[]): string {
  return JSON.stringify(command);
}

// Agent stub: emits an ok handoff with honest usage, and fails (exit 9) when
// SFACTORY_READ_ONLY does not match the step's declared permissions — only the
// read-only factory-review step may observe SFACTORY_READ_ONLY=1.
const AGENT_OK = argv([
  NODE,
  "-e",
  [
    "const id=process.env.SFACTORY_WORKFLOW_STEP_ID;",
    'const ro=process.env.SFACTORY_READ_ONLY==="1";',
    'if(ro!==(id==="factory-review"))process.exit(9);',
    'process.stdout.write(JSON.stringify({status:"ok",usage:{model:"stub",inputTokens:1,outputTokens:2}}));',
  ].join(""),
]);

const jsonOut = (document: string): string =>
  argv([NODE, "-e", `process.stdout.write(JSON.stringify(${document}))`]);

const PASS_ENV = {
  SFACTORY_WORKFLOW_AGENT_COMMAND: AGENT_OK,
  // Inner command stubs shaped like the real inspections each guard parses.
  SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND: jsonOut("{implementationAllowed:true}"),
  SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND: argv([NODE, "-e", "process.exit(0)"]),
  SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND: jsonOut(
    '{review:{status:"fresh",severitySummary:{severityCounts:{critical:0,high:0,medium:0,low:0},blockingFindings:0}}}',
  ),
};

describe("repo .factory/workflow.json", () => {
  test("validates against the configured approved models", () => {
    const dir = repo();
    const payload = parseCliJson<{ valid: boolean; steps: string[]; problems: string[] }>(
      runCli(["workflow", "validate", "--json"], dir),
    );
    expect(payload.valid).toBe(true);
    expect(payload.problems).toEqual([]);
    expect(payload.steps).toEqual([
      "factory-spec",
      "guard-spec",
      "factory-run",
      "guard-verify",
      "factory-review",
      "guard-review",
      "human-merge-gate",
    ]);
  });

  test("dry run validates without executing steps, sentinels, or audit entries", () => {
    const dir = repo();
    const result = runWorkflow(dir, ["--dry-run", "--run-id", "repo-dry"], PASS_ENV);
    expectCliSuccess(result);
    expect(existsSync(sentinelPathFor(dir, "repo-dry", "guard-spec"))).toBe(false);
    expect(readVerifiedAuditEntries(dir)).toEqual([]);
  });

  test("stubbed pass reaches the human merge gate with exit 2 and guard sentinels", () => {
    const dir = repo();
    const result = runWorkflow(dir, ["--issue", "7", "--run-id", "repo-pass", "--json"], PASS_ENV);
    expect(result.status).toBe(2);
    const payload = JSON.parse(result.stdout) as {
      outcome: string;
      exitCode: number;
      executions: { step: string; outcome: string }[];
    };
    expect(payload.outcome).toBe("punch_to_human");
    expect(payload.exitCode).toBe(2);
    expect(payload.executions.map((entry) => entry.step)).toEqual([
      "factory-spec",
      "guard-spec",
      "factory-run",
      "guard-verify",
      "factory-review",
      "guard-review",
      "human-merge-gate",
    ]);
    for (const guard of ["guard-spec", "guard-verify", "guard-review"]) {
      expect(existsSync(sentinelPathFor(dir, "repo-pass", guard))).toBe(true);
    }
    const entries = readVerifiedAuditEntries(dir).filter((entry) => entry.runId === "repo-pass");
    expect(entries[0]?.inputTokens).toBe(1);
    expect(entries[0]?.issueNumber).toBe(7);
  });

  test("fails closed with exit 1 when a guard step fails", () => {
    const dir = repo();
    const result = runWorkflow(dir, ["--run-id", "repo-fail"], {
      ...PASS_ENV,
      SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND: argv([NODE, "-e", "process.exit(3)"]),
    });
    expect(result.status).toBe(1);
    const entries = readVerifiedAuditEntries(dir);
    const failed = entries.find((entry) => entry.step === "guard-verify");
    expect(failed?.outcome).toBe("fail_workflow");
    expect(failed?.detailCode).toBe("STEP_NONZERO_EXIT");
    // Steps after the failed guard never executed.
    expect(entries.some((entry) => entry.step === "factory-review")).toBe(false);
  });

  test("fails closed with SENTINEL_REFUSED when a required sentinel is missing", () => {
    const dir = repo();
    // A derived ordering where the sentinel-requiring agent runs before its
    // guard has ever emitted for this run.
    const source = JSON.parse(
      readFileSync(path.join(dir, ".factory", "workflow.json"), "utf8"),
    ) as { steps: { id: string }[] };
    const steps = [...source.steps];
    const runIndex = steps.findIndex((step) => step.id === "factory-run");
    const [factoryRun] = steps.splice(runIndex, 1);
    steps.unshift(factoryRun!);
    writeFileSync(
      path.join(dir, ".factory", "workflow-refusal.json"),
      `${JSON.stringify({ schemaVersion: 1, steps }, null, 2)}\n`,
    );
    const result = runWorkflow(
      dir,
      ["--file", ".factory/workflow-refusal.json", "--run-id", "repo-refusal"],
      PASS_ENV,
    );
    expect(result.status).toBe(1);
    const entries = readVerifiedAuditEntries(dir);
    expect(entries[0]?.step).toBe("factory-run");
    expect(entries[0]?.detailCode).toBe("SENTINEL_REFUSED");
  });
});
