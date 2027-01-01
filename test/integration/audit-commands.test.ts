import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AUDIT_LOG_RELATIVE_PATH } from "../../src/core/audit.js";
import {
  expectCliFailure,
  expectCliJsonFailure,
  expectCliSuccess,
  parseCliJson,
  runCli,
} from "../helpers/cli.js";
import {
  cleanupTempDirs,
  createGitRepo,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function repo(): string {
  const dir = createGitRepo();
  writeFactoryConfig(dir);
  return dir;
}

function recordArgs(overrides: string[] = []): string[] {
  return [
    "audit",
    "record",
    "--run-id",
    "run-1",
    "--step",
    "implement",
    "--step-type",
    "agent",
    "--outcome",
    "pass",
    ...overrides,
  ];
}

function tamper(dir: string): void {
  const file = path.join(dir, AUDIT_LOG_RELATIVE_PATH);
  const raw = readFileSync(file, "utf8");
  const middle = Math.floor(raw.length / 2);
  writeFileSync(file, `${raw.slice(0, middle)}x${raw.slice(middle + 1)}`);
}

describe("audit record approved models", () => {
  test("rejects missing and unlisted models before appending, and accepts allowlisted ones", () => {
    const dir = createGitRepo();
    writeFactoryConfig(dir, { security: { approvedModels: ["gpt-5"] } });
    for (const extra of [[], ["--model", "other"]]) {
      const result = runCli(recordArgs(extra), dir);
      expectCliFailure(result, "INVALID_INPUT");
      expect(result.stderr).toMatch(/approvedModels/);
    }
    expect(() => readFileSync(path.join(dir, AUDIT_LOG_RELATIVE_PATH), "utf8")).toThrow();
    expectCliSuccess(runCli(recordArgs(["--model", "gpt-5"]), dir));
  });
});

describe("audit verify", () => {
  test("exits 0 on a missing log in human and JSON modes", () => {
    const dir = repo();
    const human = runCli(["audit", "verify"], dir);
    expectCliSuccess(human);
    expect(human.stdout).toContain("0 entries");

    const json = parseCliJson<{ type: string; entries: number }>(
      runCli(["audit", "verify", "--json"], dir),
    );
    expect(json.type).toBe("sfactory.audit-verify");
    expect(json.entries).toBe(0);
  });

  test("summarizes an intact log and fails closed with AUDIT_CORRUPT on a 1-byte edit", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(), dir));
    expectCliSuccess(
      runCli(
        recordArgs([
          "--run-id",
          "run-2",
          "--step",
          "verify",
          "--step-type",
          "guard",
          "--outcome",
          "fail_workflow",
          "--exit-code",
          "1",
        ]),
        dir,
      ),
    );
    const json = parseCliJson<{ entries: number; lastSeq: number; lastHash: string }>(
      runCli(["audit", "verify", "--json"], dir),
    );
    expect(json.entries).toBe(2);
    expect(json.lastSeq).toBe(2);
    expect(json.lastHash).toMatch(/^[0-9a-f]{64}$/);

    tamper(dir);
    expectCliFailure(runCli(["audit", "verify"], dir), "AUDIT_CORRUPT");
    expectCliJsonFailure(runCli(["audit", "verify", "--json"], dir), "AUDIT_CORRUPT");
  });
});

describe("audit trace", () => {
  test("fails with INVALID_INPUT when <run-id> is absent or unknown", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(), dir));
    expectCliFailure(runCli(["audit", "trace"], dir), "INVALID_INPUT");
    expectCliJsonFailure(runCli(["audit", "trace", "nope", "--json"], dir), "INVALID_INPUT");
  });

  test("fails closed on a corrupt log before tracing", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(), dir));
    tamper(dir);
    expectCliFailure(runCli(["audit", "trace", "run-1"], dir), "AUDIT_CORRUPT");
  });

  test("prints ordered steps, origin failure, and usage totals", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(["--input-tokens", "10", "--output-tokens", "4"]), dir));
    expectCliSuccess(
      runCli(
        recordArgs([
          "--run-id",
          "run-1",
          "--step",
          "verify",
          "--step-type",
          "guard",
          "--outcome",
          "fail_workflow",
          "--exit-code",
          "1",
          "--detail-code",
          "VERIFY_FAILED",
        ]),
        dir,
      ),
    );
    const human = runCli(["audit", "trace", "run-1"], dir);
    expectCliSuccess(human);
    expect(human.stdout).toContain("seq 1 implement");
    expect(human.stdout).toContain("seq 2 verify");
    expect(human.stdout).toContain("Origin failure: seq 2 step verify [VERIFY_FAILED]");
    expect(human.stdout).toContain("10 input tokens");

    const json = parseCliJson<{
      type: string;
      originFailure: { seq: number };
      usage: { inputTokens: number };
    }>(runCli(["audit", "trace", "run-1", "--json"], dir));
    expect(json.type).toBe("sfactory.audit-trace");
    expect(json.originFailure.seq).toBe(2);
    expect(json.usage.inputTokens).toBe(10);
  });
});

describe("audit report", () => {
  test("renders Markdown and JSON deterministically with honest denominators", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(), dir));
    expectCliSuccess(
      runCli(
        recordArgs([
          "--run-id",
          "run-2",
          "--outcome",
          "fail_workflow",
          "--exit-code",
          "1",
          "--intentional-failure",
        ]),
        dir,
      ),
    );
    expectCliSuccess(
      runCli(
        recordArgs(["--run-id", "run-3", "--outcome", "punch_to_human", "--exit-code", "1"]),
        dir,
      ),
    );
    const md = runCli(["audit", "report"], dir);
    expectCliSuccess(md);
    expect(md.stdout).toContain("# sfactory audit report");
    expect(md.stdout).toContain("pending human");

    const first = parseCliJson<{
      report: { runs: { completed: number; pending: number }; rates: { clean: number | null } };
    }>(runCli(["audit", "report", "--json"], dir));
    expect(first.report.runs.completed).toBe(2);
    expect(first.report.runs.pending).toBe(1);
    expect(first.report.rates.clean).toBe(1);

    const second = runCli(["audit", "report", "--json"], dir);
    expectCliSuccess(second);
    expect(second.stdout).toBe(runCli(["audit", "report", "--json"], dir).stdout);
    expect(first).toEqual(JSON.parse(second.stdout));
  });

  test("rejects an invalid --format and refuses protected or symlinked --output paths", () => {
    const dir = repo();
    expectCliSuccess(runCli(recordArgs(), dir));
    expectCliFailure(runCli(["audit", "report", "--format", "yaml"], dir), "CLI_USAGE");

    for (const store of ["approvals", "escalations", "reviews", "audit", "issue-ownership"]) {
      const result = runCli(
        ["audit", "report", "--output", path.join(".factory", store, "report.md")],
        dir,
      );
      expect(result.status, store).toBe(1);
      expect(result.stderr).toContain("protected store");
    }

    if (process.platform !== "win32") {
      const outside = path.join(makeTempDir(), "report.md");
      symlinkSync(outside, path.join(dir, "linked-report.md"));
      expectCliFailure(
        runCli(["audit", "report", "--output", "linked-report.md"], dir),
        "INVALID_INPUT",
      );
    }

    const outPath = path.join(dir, "report.md");
    const written = runCli(["audit", "report", "--output", "report.md"], dir);
    expectCliSuccess(written);
    expect(readFileSync(outPath, "utf8")).toContain("# sfactory audit report");
  });
});

describe("audit record", () => {
  test("appends a hash-chained entry and reports it", () => {
    const dir = repo();
    const json = parseCliJson<{
      type: string;
      entry: { seq: number; entryHash: string; issueNumber?: number; prNumber?: number };
    }>(runCli(recordArgs(["--json", "--issue", "12", "--pr", "34", "--detail-code", "OK"]), dir));
    expect(json.type).toBe("sfactory.audit-record");
    expect(json.entry.seq).toBe(1);
    expect(json.entry.issueNumber).toBe(12);
    expect(json.entry.prNumber).toBe(34);
  });

  test("rejects invalid or conflicting flag combinations", () => {
    const dir = repo();
    const base = ["audit", "record", "--run-id", "r", "--step", "s"];
    for (const args of [
      ["audit", "record", "--run-id", "r"],
      [...base, "--step-type", "robot", "--outcome", "pass"],
      [...base, "--step-type", "agent", "--outcome", "maybe"],
      [...base, "--step-type", "agent", "--outcome", "pass", "--attempt", "third"],
      [...base, "--step-type", "guard", "--outcome", "pass", "--input-tokens", "5"],
      [...base, "--step-type", "human", "--outcome", "pass", "--usage-unavailable"],
      [
        ...base,
        "--step-type",
        "agent",
        "--outcome",
        "pass",
        "--usage-unavailable",
        "--cost-usd",
        "0.01",
      ],
      [...base, "--step-type", "agent", "--outcome", "pass", "--input-hash", "not-a-digest"],
      [...base, "--step-type", "agent", "--outcome", "pass", "--detail-code", "lowercase"],
      [...base, "--step-type", "agent", "--outcome", "pass", "--exit-code", "x"],
    ]) {
      const result = runCli(args, dir);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
    }
    // Nothing was appended by rejected invocations.
    const json = parseCliJson<{ entries: number }>(runCli(["audit", "verify", "--json"], dir));
    expect(json.entries).toBe(0);
  });
});
