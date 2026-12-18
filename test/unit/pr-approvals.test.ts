import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  findMatchingPrApproval,
  parsePrApprovalArtifact,
  writePrApprovalArtifact,
} from "../../src/core/pr-approvals.js";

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
    const match = findMatchingPrApproval(root, {
      ...requirement,
      exceptionKinds: [...requirement.exceptionKinds],
    });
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
      expect(
        findMatchingPrApproval(root, {
          ...requirement,
          ...override,
          exceptionKinds: ["untrusted"],
        }).approved,
      ).toBe(false);
    }
    expect(
      findMatchingPrApproval(root, { ...requirement, exceptionKinds: ["control-plane"] }).approved,
    ).toBe(false);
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
    writeFileSync(path.join(root, ".factory", "approvals", "bad.json"), "{not json");
    const match = findMatchingPrApproval(root, { ...requirement, exceptionKinds: ["untrusted"] });
    expect(match.approved).toBe(false);
    expect(match.problems.join("\n")).toContain("ignoring malformed approval artifact bad.json");
  });
});
