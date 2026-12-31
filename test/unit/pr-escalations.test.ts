import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_PR_ESCALATION_TTL_MS,
  findMatchingPrEscalation,
  listPrEscalations,
  parsePrEscalationRecord,
  writePrEscalationRecord,
} from "../../src/core/pr-escalations.js";

const FIXED_REQUESTED_AT = "2026-01-02T03:04:05.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_REQUESTED_AT) + 60 * 1000;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-escalation-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const head = "0123456789abcdef0123456789abcdef01234567";
const base = "89abcdef0123456789abcdef0123456789abcdef";
const requirement = {
  repository: "example/repo",
  prNumber: 7,
  headRefOid: head,
  baseRefOid: base,
  exceptionKinds: ["untrusted", "control-plane"] as const,
};

describe("PR escalation records", () => {
  test("round-trips a digest-valid record and matches exact repository/head/base/kinds", () => {
    const root = tempDir();
    const written = writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["control-plane", "untrusted", "control-plane"],
      requestedBy: "human-operator",
      requestedAt: FIXED_REQUESTED_AT,
    });
    const parsed = parsePrEscalationRecord(written.record);
    expect(parsed.digest).toBe(written.record.digest);
    expect(parsed.exceptionKinds).toEqual(["control-plane", "untrusted"]);
    const match = findMatchingPrEscalation(
      root,
      {
        ...requirement,
        exceptionKinds: [...requirement.exceptionKinds],
      },
      { nowMs: FIXED_NOW_MS },
    );
    expect(match.matched).toBe(true);
    expect(match.recordPath).toBe(written.path);
  });

  test("rejects malformed records and digest tampering", () => {
    const root = tempDir();
    const written = writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    const tampered = { ...written.record, requestedBy: "attacker" };
    expect(() => parsePrEscalationRecord(tampered)).toThrow(/digest does not match/);
    expect(() => parsePrEscalationRecord({ ...written.record, digest: "x".repeat(64) })).toThrow(
      /digest/,
    );
    expect(() => parsePrEscalationRecord({ ...written.record, exceptionKinds: [] })).toThrow(
      /exceptionKinds/,
    );
    expect(() =>
      parsePrEscalationRecord({
        ...written.record,
        requestedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    ).toThrow(/future/);
  });

  test("does not match changed head/base, another repository, or missing exception kinds", () => {
    const root = tempDir();
    writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    for (const override of [
      { headRefOid: base },
      { baseRefOid: head },
      { repository: "other/repo" },
      { prNumber: 8 },
    ]) {
      const match = findMatchingPrEscalation(root, {
        ...requirement,
        ...override,
        exceptionKinds: ["untrusted"],
      });
      expect(match.matched).toBe(false);
      if (override.headRefOid || override.baseRefOid) {
        expect(match.headBaseMismatch).toBe(true);
      } else {
        expect(match.headBaseMismatch).toBeUndefined();
      }
    }
    const missingKind = findMatchingPrEscalation(root, {
      ...requirement,
      exceptionKinds: ["control-plane"],
    });
    expect(missingKind.matched).toBe(false);
    expect(missingKind.problems.join("\n")).toContain("does not cover: control-plane");
  });

  test("writer validates record content before creating a local record", () => {
    const root = tempDir();
    expect(() =>
      writePrEscalationRecord(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: "not-a-sha",
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      }),
    ).toThrow(/head\/base commit IDs/);
    expect(() =>
      writePrEscalationRecord(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: [],
      }),
    ).toThrow(/exceptionKinds/);
  });

  test("ignores empty and malformed record files while reporting bounded diagnostics", () => {
    const root = tempDir();
    mkdirSync(path.join(root, ".factory", "escalations"), { recursive: true });
    if (process.platform !== "win32") {
      chmodSync(path.join(root, ".factory", "escalations"), 0o700);
    }
    writeFileSync(path.join(root, ".factory", "escalations", "bad.json"), "{not json", {
      mode: 0o600,
    });
    writeFileSync(path.join(root, ".factory", "escalations", "empty.json"), "", { mode: 0o600 });
    const match = findMatchingPrEscalation(root, {
      ...requirement,
      exceptionKinds: ["untrusted" as const],
    });
    expect(match.matched).toBe(false);
    expect(match.problems.join("\n")).toContain("ignoring malformed escalation record bad.json");
    expect(match.problems.join("\n")).toContain("ignoring malformed escalation record empty.json");
  });

  test("expires records after the TTL using the injected clock", () => {
    const root = tempDir();
    writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted", "control-plane"],
      requestedAt: FIXED_REQUESTED_AT,
    });
    const requirementInput = { ...requirement, exceptionKinds: ["untrusted" as const] };
    expect(findMatchingPrEscalation(root, requirementInput, { nowMs: FIXED_NOW_MS }).matched).toBe(
      true,
    );
    const expired = findMatchingPrEscalation(root, requirementInput, {
      nowMs: FIXED_NOW_MS + DEFAULT_PR_ESCALATION_TTL_MS + 1,
    });
    expect(expired.matched).toBe(false);
    expect(expired.problems.join("\n")).toContain("expired");
    // A real-clock read long after 2026-01 must also treat the record as expired.
    expect(findMatchingPrEscalation(root, requirementInput).matched).toBe(false);
  });

  test("rejects records whose filename does not match their digest", () => {
    const root = tempDir();
    const written = writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    const directory = path.dirname(written.path);
    const renamed = path.join(directory, "renamed.json");
    writeFileSync(renamed, JSON.stringify(written.record), { mode: 0o600 });
    rmSync(written.path);
    const match = findMatchingPrEscalation(root, {
      ...requirement,
      exceptionKinds: ["untrusted" as const],
    });
    expect(match.matched).toBe(false);
    expect(match.problems.join("\n")).toContain("filename does not match its digest");
  });

  test.skipIf(process.platform === "win32")(
    "refuses symlinked and broadly-permitted escalation paths",
    () => {
      const root = tempDir();
      const written = writePrEscalationRecord(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      });
      const requirementInput = { ...requirement, exceptionKinds: ["untrusted" as const] };
      expect(findMatchingPrEscalation(root, requirementInput).matched).toBe(true);

      // Broad file permissions invalidate the record.
      chmodSync(written.path, 0o644);
      const broadFile = findMatchingPrEscalation(root, requirementInput);
      expect(broadFile.matched).toBe(false);
      expect(broadFile.problems.join("\n")).toContain("group/other permissions");
      chmodSync(written.path, 0o600);

      // Broad directory permissions invalidate the whole store.
      chmodSync(path.dirname(written.path), 0o755);
      const broadDir = findMatchingPrEscalation(root, requirementInput);
      expect(broadDir.matched).toBe(false);
      expect(broadDir.problems.join("\n")).toContain("directory permissions are too broad");
      chmodSync(path.dirname(written.path), 0o700);

      // A symlinked record file is never followed.
      const target = path.join(root, "elsewhere.json");
      writeFileSync(target, JSON.stringify(written.record), { mode: 0o600 });
      rmSync(written.path);
      symlinkSync(target, written.path);
      const symlinked = findMatchingPrEscalation(root, requirementInput);
      expect(symlinked.matched).toBe(false);
      expect(symlinked.problems.join("\n")).toContain("symlinked escalation record");
    },
  );

  test("list returns an empty result when no records exist", () => {
    expect(listPrEscalations(tempDir())).toEqual([]);
  });

  test("list reports record fields and expiry status with the injected clock", () => {
    const root = tempDir();
    const written = writePrEscalationRecord(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted", "control-plane"],
      requestedBy: "human-operator",
      requestedAt: FIXED_REQUESTED_AT,
    });
    const [fresh] = listPrEscalations(root, { nowMs: FIXED_NOW_MS });
    expect(fresh?.file).toBe(path.basename(written.path));
    expect(fresh?.record?.prNumber).toBe(7);
    expect(fresh?.record?.exceptionKinds).toEqual(["control-plane", "untrusted"]);
    expect(fresh?.record?.requestedAt).toBe(FIXED_REQUESTED_AT);
    expect(fresh?.expired).toBe(false);
    const [stale] = listPrEscalations(root, {
      nowMs: FIXED_NOW_MS + DEFAULT_PR_ESCALATION_TTL_MS + 1,
    });
    expect(stale?.expired).toBe(true);
  });

  test("list reports malformed and symlinked entries without failing", () => {
    const root = tempDir();
    const directory = path.join(root, ".factory", "escalations");
    mkdirSync(directory, { recursive: true });
    if (process.platform !== "win32") {
      chmodSync(directory, 0o700);
    }
    writeFileSync(path.join(directory, "bad.json"), "{not json", { mode: 0o600 });
    writeFileSync(path.join(directory, "ignored.txt"), "not a record", { mode: 0o600 });
    const entries = listPrEscalations(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.file).toBe("bad.json");
    expect(entries[0]?.record).toBeUndefined();
    expect(entries[0]?.malformed).toBeTruthy();
  });

  test.skipIf(process.platform === "win32")(
    "list refuses a symlinked escalations directory and reports symlinked records as malformed",
    () => {
      const root = tempDir();
      const outside = path.join(root, "outside-escalations");
      mkdirSync(outside);
      writeFileSync(path.join(outside, "victim.json"), "{not json", { mode: 0o600 });
      mkdirSync(path.join(root, ".factory"));
      symlinkSync(outside, path.join(root, ".factory", "escalations"));
      expect(() => listPrEscalations(root)).toThrow(/symlink/);
      rmSync(path.join(root, ".factory", "escalations"));

      const written = writePrEscalationRecord(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      });
      const target = path.join(root, "outside-record.json");
      writeFileSync(target, readFileSync(written.path, "utf8"), { mode: 0o600 });
      rmSync(written.path);
      symlinkSync(target, written.path);
      const entries = listPrEscalations(root);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.malformed).toContain("symlinked escalation records");
    },
  );

  test.skipIf(process.platform === "win32")(
    "write refuses a symlinked escalations directory",
    () => {
      const root = tempDir();
      const real = path.join(root, "real-escalations");
      mkdirSync(real);
      mkdirSync(path.join(root, ".factory"));
      symlinkSync(real, path.join(root, ".factory", "escalations"));
      expect(() =>
        writePrEscalationRecord(root, {
          repository: "example/repo",
          prNumber: 7,
          headRefOid: head,
          baseRefOid: base,
          exceptionKinds: ["untrusted"],
        }),
      ).toThrow(/symlink/);
      const match = findMatchingPrEscalation(root, {
        ...requirement,
        exceptionKinds: ["untrusted" as const],
      });
      expect(match.matched).toBe(false);
      expect(match.problems.join("\n")).toContain("symlink");
    },
  );
});
