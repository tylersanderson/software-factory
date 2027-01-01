import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  chmodSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  appendAuditEntry,
  describeAuditAppendFailure,
  inspectAuditStore,
  AUDIT_GENESIS_PREV_HASH,
  AUDIT_LOG_RELATIVE_PATH,
  verifyAuditChain,
  type AuditEntry,
  type AuditEntryInput,
} from "../../src/core/audit.js";
import { FactoryError } from "../../src/core/errors.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function baseInput(overrides: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    runId: "run-1",
    step: "issue.transition",
    stepType: "agent",
    attempt: "first-pass",
    outcome: "pass",
    intentionalFailure: false,
    exitCode: 0,
    ...overrides,
  };
}

function expectAuditCorrupt(fn: () => unknown): void {
  try {
    fn();
    expect.unreachable("expected AUDIT_CORRUPT");
  } catch (error) {
    expect(error).toBeInstanceOf(FactoryError);
    expect((error as FactoryError).code).toBe("AUDIT_CORRUPT");
  }
}

function readEntries(root: string): AuditEntry[] {
  return readFileSync(path.join(root, AUDIT_LOG_RELATIVE_PATH), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AuditEntry);
}

describe("appendAuditEntry", () => {
  test("writes a genesis entry with seq 1 and zero prevHash", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    const entry = appendAuditEntry(root, baseInput());
    expect(entry.seq).toBe(1);
    expect(entry.prevHash).toBe(AUDIT_GENESIS_PREV_HASH);
    expect(entry.entryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.schemaVersion).toBe(1);
    expect(entry.type).toBe("sfactory.audit-entry");
    expect(verifyAuditChain(root)).toEqual({
      entries: 1,
      lastSeq: 1,
      lastHash: entry.entryHash,
    });
  });

  test("chains monotonic seq and prevHash across entries", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    const first = appendAuditEntry(root, baseInput());
    const second = appendAuditEntry(
      root,
      baseInput({ runId: "run-2", outcome: "fail_workflow", exitCode: 1 }),
    );
    const third = appendAuditEntry(root, baseInput({ runId: "run-3", outcome: "punch_to_human" }));
    expect(second.seq).toBe(2);
    expect(second.prevHash).toBe(first.entryHash);
    expect(third.seq).toBe(3);
    expect(third.prevHash).toBe(second.entryHash);
    expect(verifyAuditChain(root).entries).toBe(3);
  });

  test("uses owner-only permissions on POSIX", () => {
    if (process.platform === "win32") return;
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput());
    expect(lstatSync(path.join(root, ".factory", "audit")).mode & 0o777).toBe(0o700);
    expect(lstatSync(path.join(root, AUDIT_LOG_RELATIVE_PATH)).mode & 0o777).toBe(0o600);
  });

  test("refuses to write through a symlinked audit directory", () => {
    if (process.platform === "win32") return;
    const root = makeTempDir();
    const outside = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    symlinkSync(outside, path.join(root, ".factory", "audit"));
    expect(() => appendAuditEntry(root, baseInput())).toThrowError(FactoryError);
    expect(() => appendAuditEntry(root, baseInput())).toThrowError(/symlink/);
  });

  test("refuses to append through a symlinked log file", () => {
    if (process.platform === "win32") return;
    const root = makeTempDir();
    const outside = path.join(makeTempDir(), "elsewhere.jsonl");
    writeFileSync(outside, "");
    mkdirSync(path.join(root, ".factory", "audit"), { recursive: true });
    symlinkSync(outside, path.join(root, AUDIT_LOG_RELATIVE_PATH));
    expect(() => appendAuditEntry(root, baseInput())).toThrowError(/symlink/);
  });

  test("rejects agent usage fields on guard and human steps", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    for (const stepType of ["guard", "human"] as const) {
      expect(() => appendAuditEntry(root, baseInput({ stepType, model: "adaptive" }))).toThrowError(
        /only permitted on agent steps/,
      );
      expect(() => appendAuditEntry(root, baseInput({ stepType, inputTokens: 10 }))).toThrowError(
        /only permitted on agent steps/,
      );
    }
    expect(existsSync(path.join(root, AUDIT_LOG_RELATIVE_PATH))).toBe(false);
  });

  test("accepts usage fields on agent steps and validates their shape", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    const entry = appendAuditEntry(
      root,
      baseInput({ model: "adaptive", inputTokens: 10, outputTokens: 5, costUsd: 0.01 }),
    );
    expect(entry.model).toBe("adaptive");
    expect(entry.inputTokens).toBe(10);
    expect(() => appendAuditEntry(root, baseInput({ inputTokens: -1 }))).toThrowError(FactoryError);
    expect(() => appendAuditEntry(root, baseInput({ costUsd: Number.NaN }))).toThrowError(
      FactoryError,
    );
  });

  test("rejects invalid required fields before touching the log", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    expect(() => appendAuditEntry(root, baseInput({ runId: "" }))).toThrowError(FactoryError);
    expect(() => appendAuditEntry(root, baseInput({ stepType: "robot" as never }))).toThrowError(
      FactoryError,
    );
    expect(() => appendAuditEntry(root, baseInput({ outcome: "maybe" as never }))).toThrowError(
      FactoryError,
    );
    expect(() => appendAuditEntry(root, baseInput({ inputHash: "not-a-digest" }))).toThrowError(
      FactoryError,
    );
    expect(existsSync(path.join(root, AUDIT_LOG_RELATIVE_PATH))).toBe(false);
  });
});

describe("verifyAuditChain", () => {
  test("treats a missing or empty log as cleanly valid", () => {
    const root = makeTempDir();
    expect(verifyAuditChain(root)).toEqual({ entries: 0 });
    mkdirSync(path.join(root, ".factory", "audit"), { recursive: true });
    writeFileSync(path.join(root, AUDIT_LOG_RELATIVE_PATH), "");
    expect(verifyAuditChain(root)).toEqual({ entries: 0 });
  });

  test("fails closed with AUDIT_CORRUPT when a mid-log byte is modified", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput({ runId: "a" }));
    appendAuditEntry(root, baseInput({ runId: "b" }));
    appendAuditEntry(root, baseInput({ runId: "c" }));
    const file = path.join(root, AUDIT_LOG_RELATIVE_PATH);
    const raw = readFileSync(file, "utf8");
    const middle = Math.floor(raw.length / 2);
    const replacement = raw[middle] === "a" ? "b" : "a";
    writeFileSync(file, `${raw.slice(0, middle)}${replacement}${raw.slice(middle + 1)}`);
    try {
      verifyAuditChain(root);
      expect.unreachable("verifyAuditChain should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FactoryError);
      expect((error as FactoryError).code).toBe("AUDIT_CORRUPT");
    }
  });

  test("detects deleted, inserted, and reordered entries", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput({ runId: "a" }));
    appendAuditEntry(root, baseInput({ runId: "b" }));
    appendAuditEntry(root, baseInput({ runId: "c" }));
    const file = path.join(root, AUDIT_LOG_RELATIVE_PATH);
    const original = readFileSync(file, "utf8");
    const lines = original.split("\n").filter(Boolean);

    writeFileSync(file, `${lines[0]}\n${lines[2]}\n`);
    expectAuditCorrupt(() => verifyAuditChain(root));

    writeFileSync(file, `${lines[0]}\n${lines[0]}\n${lines[1]}\n${lines[2]}\n`);
    expectAuditCorrupt(() => verifyAuditChain(root));

    writeFileSync(file, `${lines[1]}\n${lines[0]}\n${lines[2]}\n`);
    expectAuditCorrupt(() => verifyAuditChain(root));

    writeFileSync(file, `${lines[0]}\nnot json\n${lines[2]}\n`);
    expectAuditCorrupt(() => verifyAuditChain(root));

    writeFileSync(file, original);
    expect(verifyAuditChain(root).entries).toBe(3);
  });

  test("detects an appended entry written outside appendAuditEntry", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput({ runId: "a" }));
    const file = path.join(root, AUDIT_LOG_RELATIVE_PATH);
    const forged = JSON.parse(readFileSync(file, "utf8").split("\n")[0]!) as AuditEntry;
    forged.seq = 2;
    writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(forged)}\n`);
    expectAuditCorrupt(() => verifyAuditChain(root));
  });

  test("appendAuditEntry fails closed on a corrupt tail", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput({ runId: "a" }));
    const file = path.join(root, AUDIT_LOG_RELATIVE_PATH);
    writeFileSync(file, `${readFileSync(file, "utf8")}{"seq":2}\n`);
    expectAuditCorrupt(() => appendAuditEntry(root, baseInput({ runId: "b" })));
    expect(readEntries(root).length).toBe(2);
  });
});

describe("inspectAuditStore", () => {
  test("reports nothing for an absent or healthy store", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    expect(inspectAuditStore(root)).toEqual([]);
    appendAuditEntry(root, baseInput());
    expect(inspectAuditStore(root)).toEqual([]);
  });

  test("reports corrupt chains, broad permissions, and symlinked containment", () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    appendAuditEntry(root, baseInput());
    const file = path.join(root, AUDIT_LOG_RELATIVE_PATH);
    writeFileSync(file, `${readFileSync(file, "utf8")}junk\n`);
    expect(inspectAuditStore(root).join(" ")).toContain("AUDIT_CORRUPT");
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      expect(inspectAuditStore(root).join(" ")).toContain("permissions 644");
    }
    const linked = makeTempDir();
    mkdirSync(path.join(linked, ".factory"), { recursive: true });
    symlinkSync(root, path.join(linked, ".factory", "audit"));
    expect(inspectAuditStore(linked).join(" ")).toContain("symlink");
  });
});

describe("describeAuditAppendFailure", () => {
  test("is single-line and bounded", () => {
    const text = describeAuditAppendFailure(new Error(`a\nb${"x".repeat(500)}`));
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThan(220);
  });
});
