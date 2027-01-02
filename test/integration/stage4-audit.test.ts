import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  appendAuditEntry,
  AUDIT_LOG_RELATIVE_PATH,
  type AuditEntryInput,
} from "../../src/core/audit.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

// Offline tests for scripts/stage4-audit.mjs, the repo-local helper that
// snapshots the verified live audit chain into the committed Stage 4 artifact
// audit/audit.jsonl and regenerates reports/e2e_report.md deterministically.

afterEach(() => cleanupTempDirs());

const SCRIPT = path.join(process.cwd(), "scripts", "stage4-audit.mjs");

function baseInput(overrides: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    runId: "run-1",
    step: "workflow.factory-spec",
    stepType: "agent",
    attempt: "first-pass",
    outcome: "pass",
    intentionalFailure: false,
    exitCode: 0,
    model: "claude-sonnet-5.5",
    inputTokens: 1000,
    outputTokens: 200,
    costUsd: 0.01,
    ...overrides,
  };
}

// Builds a small valid hash-chained audit log in a temp root and returns the
// path to a copy of the jsonl file.
function makeChain(entries = 3): string {
  const root = makeTempDir();
  mkdirSync(path.join(root, ".factory"), { recursive: true });
  for (let i = 0; i < entries; i += 1) {
    appendAuditEntry(root, baseInput({ runId: `run-${i}` }));
  }
  const target = path.join(makeTempDir(), "audit.jsonl");
  copyFileSync(path.join(root, AUDIT_LOG_RELATIVE_PATH), target);
  return target;
}

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    return {
      status: 0,
      stdout: execFileSync(process.execPath, [SCRIPT, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
      stderr: "",
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { status: err.status, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("stage4-audit.mjs", () => {
  test("verify accepts a valid chain and reports entries", () => {
    const file = makeChain();
    const result = run(["verify", "--file", file, "--json"]);
    expect(result.status).toBe(0);
    const doc = JSON.parse(result.stdout) as { valid: boolean; entries: number };
    expect(doc.valid).toBe(true);
    expect(doc.entries).toBe(3);
  });

  test("verify fails closed with AUDIT_CORRUPT on a one-byte mid-log edit", () => {
    const file = makeChain();
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    const mid = 1;
    const chars = lines[mid]!.split("");
    const idx = Math.floor(chars.length / 2);
    chars[idx] = chars[idx] === "x" ? "y" : "x";
    lines[mid] = chars.join("");
    writeFileSync(file, `${lines.join("\n")}\n`);
    const result = run(["verify", "--file", file, "--json"]);
    expect(result.status).toBe(1);
    const doc = JSON.parse(result.stdout) as { valid: boolean; error: string };
    expect(doc.valid).toBe(false);
    expect(doc.error).toContain("corrupt");
  });

  test("verify fails closed on a deleted entry", () => {
    const file = makeChain();
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    lines.splice(1, 1);
    writeFileSync(file, `${lines.join("\n")}\n`);
    expect(run(["verify", "--file", file]).status).toBe(1);
  });

  test("verify refuses symlinked audit files", () => {
    const file = makeChain();
    const link = path.join(makeTempDir(), "link.jsonl");
    symlinkSync(file, link);
    const result = run(["verify", "--file", link]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("symlink");
  });

  test("report regeneration is deterministic across runs", () => {
    const file = makeChain();
    const first = path.join(makeTempDir(), "r1.md");
    const second = path.join(makeTempDir(), "r2.md");
    expect(run(["report", "--file", file, "--format", "md", "--output", first]).status).toBe(0);
    expect(run(["report", "--file", file, "--format", "md", "--output", second]).status).toBe(0);
    expect(readFileSync(first, "utf8")).toBe(readFileSync(second, "utf8"));
    expect(readFileSync(first, "utf8")).toContain("# sfactory audit report");
  });

  test("report refuses a tampered chain instead of analyzing it", () => {
    const file = makeChain();
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    lines[0] = lines[0]!.replace('"pass"', '"fail_workflow"');
    writeFileSync(file, `${lines.join("\n")}\n`);
    const out = path.join(makeTempDir(), "report.md");
    const result = run(["report", "--file", file, "--output", out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unverified");
  });

  test("snapshot copies a verified chain and writes the report", () => {
    const source = makeChain();
    const dir = makeTempDir();
    const dest = path.join(dir, "audit", "audit.jsonl");
    const report = path.join(dir, "reports", "e2e_report.md");
    const result = run(["snapshot", "--source", source, "--dest", dest, "--report", report]);
    expect(result.status).toBe(0);
    expect(readFileSync(dest, "utf8")).toBe(readFileSync(source, "utf8"));
    expect(readFileSync(report, "utf8")).toContain("# sfactory audit report");
    // The snapshotted artifact independently re-verifies.
    expect(run(["verify", "--file", dest, "--json"]).status).toBe(0);
  });

  test("scripts/stage4-audit.mjs, audit/, and reports/ stay out of the npm tarball", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { files: string[] };
    const files = JSON.stringify(pkg.files);
    expect(files).not.toContain("stage4-audit");
    expect(files).not.toContain('"audit');
    expect(files).not.toContain("reports/");
    expect(pkg.files).not.toContain("scripts");
  });
});
