import {
  chmodSync,
  existsSync,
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
  DEFAULT_PR_APPROVAL_TTL_MS,
  findMatchingPrApproval,
  listPrApprovals,
  parsePrApprovalArtifact,
  prunePrApprovals,
  writePrApprovalArtifact,
} from "../../src/core/pr-approvals.js";

const FIXED_APPROVED_AT = "2026-01-02T03:04:05.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_APPROVED_AT) + 60 * 1000;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-approval-test-"));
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

describe("PR approval artifacts", () => {
  test("round-trips a digest-valid artifact and matches exact repository/head/base/kinds", () => {
    const root = tempDir();
    const written = writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["control-plane", "untrusted", "control-plane"],
      approvedBy: "human-operator",
      approvedAt: "2026-01-02T03:04:05.000Z",
    });
    const parsed = parsePrApprovalArtifact(written.artifact);
    expect(parsed.digest).toBe(written.artifact.digest);
    expect(parsed.exceptionKinds).toEqual(["control-plane", "untrusted"]);
    const match = findMatchingPrApproval(
      root,
      {
        ...requirement,
        exceptionKinds: [...requirement.exceptionKinds],
      },
      { nowMs: FIXED_NOW_MS },
    );
    expect(match.approved).toBe(true);
    expect(match.artifactPath).toBe(written.path);
  });

  test("rejects malformed artifacts and digest tampering", () => {
    const root = tempDir();
    const written = writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    const tampered = { ...written.artifact, approvedBy: "attacker" };
    expect(() => parsePrApprovalArtifact(tampered)).toThrow(/digest does not match/);
    expect(() => parsePrApprovalArtifact({ ...written.artifact, digest: "x".repeat(64) })).toThrow(
      /digest/,
    );
    expect(() => parsePrApprovalArtifact({ ...written.artifact, exceptionKinds: [] })).toThrow(
      /exceptionKinds/,
    );
    expect(() =>
      parsePrApprovalArtifact({
        ...written.artifact,
        approvedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    ).toThrow(/future/);
  });

  test("does not match changed head/base, another repository, or missing exception kinds", () => {
    const root = tempDir();
    writePrApprovalArtifact(root, {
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
      const match = findMatchingPrApproval(root, {
        ...requirement,
        ...override,
        exceptionKinds: ["untrusted"],
      });
      expect(match.approved).toBe(false);
      if (override.headRefOid || override.baseRefOid) {
        expect(match.headBaseMismatch).toBe(true);
      } else {
        expect(match.headBaseMismatch).toBeUndefined();
      }
    }
    const missingKind = findMatchingPrApproval(root, {
      ...requirement,
      exceptionKinds: ["control-plane"],
    });
    expect(missingKind.approved).toBe(false);
    expect(missingKind.headBaseMismatch).toBeUndefined();

    writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: base,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    const incompleteExactArtifactWithStaleArtifact = findMatchingPrApproval(root, {
      ...requirement,
      exceptionKinds: ["control-plane"],
    });
    expect(incompleteExactArtifactWithStaleArtifact.approved).toBe(false);
    expect(incompleteExactArtifactWithStaleArtifact.headBaseMismatch).toBe(true);
  });

  test("writer validates artifact content before creating a local record", () => {
    const root = tempDir();
    expect(() =>
      writePrApprovalArtifact(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: "not-a-sha",
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      }),
    ).toThrow(/head\/base commit IDs/);
    expect(() =>
      writePrApprovalArtifact(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: [],
      }),
    ).toThrow(/exceptionKinds/);
  });

  test("ignores malformed artifact files while reporting bounded diagnostics", () => {
    const root = tempDir();
    mkdirSync(path.join(root, ".factory", "approvals"), { recursive: true });
    if (process.platform !== "win32") {
      chmodSync(path.join(root, ".factory", "approvals"), 0o700);
    }
    writeFileSync(path.join(root, ".factory", "approvals", "bad.json"), "{not json", {
      mode: 0o600,
    });
    const match = findMatchingPrApproval(root, {
      ...requirement,
      exceptionKinds: ["untrusted" as const],
    });
    expect(match.approved).toBe(false);
    expect(match.problems.join("\n")).toContain("ignoring malformed approval artifact bad.json");
  });

  test("expires artifacts after the default TTL using the injected clock", () => {
    const root = tempDir();
    writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted", "control-plane"],
      approvedAt: FIXED_APPROVED_AT,
    });
    const requirementInput = { ...requirement, exceptionKinds: ["untrusted" as const] };
    expect(findMatchingPrApproval(root, requirementInput, { nowMs: FIXED_NOW_MS }).approved).toBe(
      true,
    );
    const expired = findMatchingPrApproval(root, requirementInput, {
      nowMs: FIXED_NOW_MS + DEFAULT_PR_APPROVAL_TTL_MS + 1,
    });
    expect(expired.approved).toBe(false);
    expect(expired.problems.join("\n")).toContain("expired");
    // A real-clock read long after 2026-01 must also treat the artifact as expired.
    expect(findMatchingPrApproval(root, requirementInput).approved).toBe(false);
  });

  test("rejects artifacts whose filename does not match their digest", () => {
    const root = tempDir();
    const written = writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
    });
    const directory = path.dirname(written.path);
    const renamed = path.join(directory, "renamed.json");
    writeFileSync(renamed, JSON.stringify(written.artifact), { mode: 0o600 });
    rmSync(written.path);
    const match = findMatchingPrApproval(root, {
      ...requirement,
      exceptionKinds: ["untrusted" as const],
    });
    expect(match.approved).toBe(false);
    expect(match.problems.join("\n")).toContain("filename does not match its digest");
  });

  test.skipIf(process.platform === "win32")(
    "refuses symlinked and broadly-permitted approval paths",
    () => {
      const root = tempDir();
      const written = writePrApprovalArtifact(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      });
      const requirementInput = { ...requirement, exceptionKinds: ["untrusted" as const] };
      expect(findMatchingPrApproval(root, requirementInput).approved).toBe(true);

      // Broad file permissions invalidate the artifact.
      chmodSync(written.path, 0o644);
      const broadFile = findMatchingPrApproval(root, requirementInput);
      expect(broadFile.approved).toBe(false);
      expect(broadFile.problems.join("\n")).toContain("group/other permissions");
      chmodSync(written.path, 0o600);

      // Broad directory permissions invalidate the whole store.
      chmodSync(path.dirname(written.path), 0o755);
      const broadDir = findMatchingPrApproval(root, requirementInput);
      expect(broadDir.approved).toBe(false);
      expect(broadDir.problems.join("\n")).toContain("directory permissions are too broad");
      chmodSync(path.dirname(written.path), 0o700);

      // A symlinked artifact file is never followed.
      const target = path.join(root, "elsewhere.json");
      writeFileSync(target, JSON.stringify(written.artifact), { mode: 0o600 });
      rmSync(written.path);
      symlinkSync(target, written.path);
      const symlinked = findMatchingPrApproval(root, requirementInput);
      expect(symlinked.approved).toBe(false);
      expect(symlinked.problems.join("\n")).toContain("symlinked approval artifact");
    },
  );

  test.skipIf(process.platform === "win32")("write refuses a symlinked approvals directory", () => {
    const root = tempDir();
    const real = path.join(root, "real-approvals");
    mkdirSync(real);
    mkdirSync(path.join(root, ".factory"));
    symlinkSync(real, path.join(root, ".factory", "approvals"));
    expect(() =>
      writePrApprovalArtifact(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      }),
    ).toThrow(/symlink/);
  });

  test.skipIf(process.platform === "win32")(
    "list and prune refuse a symlinked approvals directory without following it",
    () => {
      const root = tempDir();
      const outside = path.join(root, "outside-approvals");
      mkdirSync(outside);
      const victim = path.join(outside, "victim.json");
      writeFileSync(victim, "{not json", { mode: 0o600 });
      mkdirSync(path.join(root, ".factory"));
      symlinkSync(outside, path.join(root, ".factory", "approvals"));

      expect(() => listPrApprovals(root)).toThrow(/symlink/);
      expect(() => prunePrApprovals(root, { includeMalformed: true })).toThrow(/symlink/);
      expect(existsSync(victim)).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "list and prune reject a dangling symlinked approvals directory",
    () => {
      const root = tempDir();
      mkdirSync(path.join(root, ".factory"));
      symlinkSync(
        path.join(root, "missing-approvals-target"),
        path.join(root, ".factory", "approvals"),
      );

      expect(() => listPrApprovals(root)).toThrow(/symlink/);
      expect(() => prunePrApprovals(root, { includeMalformed: true })).toThrow(/symlink/);
    },
  );

  test.skipIf(process.platform === "win32")(
    "prune treats symlinked artifact files as malformed without reading through them",
    () => {
      const root = tempDir();
      const written = writePrApprovalArtifact(root, {
        repository: "example/repo",
        prNumber: 7,
        headRefOid: head,
        baseRefOid: base,
        exceptionKinds: ["untrusted"],
      });
      const target = path.join(root, "outside-artifact.json");
      writeFileSync(target, readFileSync(written.path, "utf8"), { mode: 0o600 });
      rmSync(written.path);
      symlinkSync(target, written.path);

      expect(listPrApprovals(root)[0]?.malformed).toContain("symlinked approval artifacts");
      const preview = prunePrApprovals(root, { dryRun: true, includeMalformed: true });
      expect(preview.removed).toEqual([
        expect.objectContaining({ file: path.basename(written.path), reason: "malformed" }),
      ]);
      expect(existsSync(target)).toBe(true);
      prunePrApprovals(root, { includeMalformed: true });
      expect(existsSync(written.path)).toBe(false);
      expect(existsSync(target)).toBe(true);
    },
  );

  test("prunes expired artifacts by preview or mutation while malformed files require opt-in", () => {
    const root = tempDir();
    const nowMs = Date.parse("2026-02-01T00:00:00.000Z");
    const current = writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 7,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
      approvedAt: "2026-01-31T00:00:00.000Z",
    });
    const expired = writePrApprovalArtifact(root, {
      repository: "example/repo",
      prNumber: 8,
      headRefOid: head,
      baseRefOid: base,
      exceptionKinds: ["untrusted"],
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const malformedPath = path.join(root, ".factory", "approvals", "malformed.json");
    writeFileSync(malformedPath, "{not json", { mode: 0o600 });

    const preview = prunePrApprovals(root, { dryRun: true, nowMs });
    expect(preview.removed).toEqual([
      expect.objectContaining({
        file: path.basename(expired.path),
        reason: "expired",
        prNumber: 8,
      }),
    ]);
    expect(preview.kept).toBe(2);
    expect(existsSync(expired.path)).toBe(true);

    const pruned = prunePrApprovals(root, { nowMs });
    expect(pruned.removed.map((entry) => entry.file)).toEqual([path.basename(expired.path)]);
    expect(existsSync(expired.path)).toBe(false);
    expect(existsSync(current.path)).toBe(true);
    expect(existsSync(malformedPath)).toBe(true);

    const malformedPreview = prunePrApprovals(root, {
      dryRun: true,
      includeMalformed: true,
      nowMs,
    });
    expect(malformedPreview.removed).toEqual([
      expect.objectContaining({ file: "malformed.json", reason: "malformed" }),
    ]);
    expect(existsSync(malformedPath)).toBe(true);
    prunePrApprovals(root, { includeMalformed: true, nowMs });
    expect(existsSync(malformedPath)).toBe(false);
  });
});
