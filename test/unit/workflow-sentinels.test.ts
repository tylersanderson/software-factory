import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  sentinelPathFor,
  verifyGuardSentinel,
  writeGuardSentinel,
  WORKFLOW_SENTINEL_KIND,
} from "../../src/core/workflow-sentinels.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const OUTPUT_HASH = createHash("sha256").update("guard output", "utf8").digest("hex");

function input(overrides: Record<string, unknown> = {}) {
  return { runId: "run-1", stepId: "gate", outputHash: OUTPUT_HASH, ...overrides };
}

describe("writeGuardSentinel", () => {
  test("writes a digest-bound sentinel with owner-only permissions", () => {
    const root = makeTempDir();
    const sentinel = writeGuardSentinel(root, input({ issueNumber: 7 }));
    expect(sentinel.type).toBe(WORKFLOW_SENTINEL_KIND);
    expect(sentinel.stepType).toBe("guard");
    expect(sentinel.issueNumber).toBe(7);
    expect(sentinel.sentinelDigest).toMatch(/^[0-9a-f]{64}$/);
    const target = sentinelPathFor(root, "run-1", "gate");
    expect(existsSync(target)).toBe(true);
    if (process.platform !== "win32") {
      expect(readFileSync(target, "utf8")).toBeTruthy();
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(target)).mode & 0o777).toBe(0o700);
    }
  });

  test("refuses to overwrite an existing sentinel", () => {
    const root = makeTempDir();
    writeGuardSentinel(root, input());
    expect(() => writeGuardSentinel(root, input())).toThrowError(/already exists/);
  });

  test("rejects invalid run/step/output identifiers", () => {
    const root = makeTempDir();
    expect(() => writeGuardSentinel(root, input({ runId: "../escape" }))).toThrowError(
      /runId is invalid/,
    );
    expect(() => writeGuardSentinel(root, input({ stepId: "Bad" }))).toThrowError(
      /stepId is invalid/,
    );
    expect(() => writeGuardSentinel(root, input({ outputHash: "nope" }))).toThrowError(/sha256/);
  });
});

describe("verifyGuardSentinel", () => {
  test("round-trips a written sentinel", () => {
    const root = makeTempDir();
    writeGuardSentinel(root, input({ issueNumber: 3 }));
    const verified = verifyGuardSentinel(root, {
      runId: "run-1",
      stepId: "gate",
      issueNumber: 3,
    });
    expect(verified.outputHash).toBe(OUTPUT_HASH);
  });

  test("rejects an issue-bound sentinel for an unbound run", () => {
    const root = makeTempDir();
    writeGuardSentinel(root, input({ issueNumber: 5 }));
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /issueNumber does not match/,
    );
  });

  test("rejects a missing sentinel", () => {
    const root = makeTempDir();
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /missing/,
    );
  });

  test("rejects an empty sentinel file", () => {
    const root = makeTempDir();
    const target = sentinelPathFor(root, "run-1", "gate");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "", { mode: 0o600 });
    chmodSync(target, 0o600);
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /empty/,
    );
  });

  test("rejects malformed and non-object sentinels", () => {
    const root = makeTempDir();
    const target = sentinelPathFor(root, "run-1", "gate");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "{not json", { mode: 0o600 });
    chmodSync(target, 0o600);
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /not valid JSON/,
    );
    writeFileSync(target, "[1]");
    chmodSync(target, 0o600);
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /not a JSON object/,
    );
  });

  test("rejects a tampered payload digest", () => {
    const root = makeTempDir();
    writeGuardSentinel(root, input());
    const target = sentinelPathFor(root, "run-1", "gate");
    const parsed = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    parsed.outputHash = "0".repeat(64);
    writeFileSync(target, JSON.stringify(parsed));
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /digest does not match/,
    );
  });

  test("rejects non-guard, wrong run/step/issue, and unknown fields", () => {
    const root = makeTempDir();
    writeGuardSentinel(root, input({ issueNumber: 5 }));
    const target = sentinelPathFor(root, "run-1", "gate");
    const original = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;

    for (const mutation of [{ stepType: "agent" }, { extra: true }, { schemaVersion: 2 }]) {
      const mutated = { ...original, ...mutation };
      writeFileSync(target, JSON.stringify(mutated));
      expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
        /sentinel/,
      );
    }
    writeFileSync(target, JSON.stringify(original));
    expect(() => verifyGuardSentinel(root, { runId: "other", stepId: "gate" })).toThrowError(
      /missing|runId/,
    );
    expect(() =>
      verifyGuardSentinel(root, { runId: "run-1", stepId: "gate", issueNumber: 6 }),
    ).toThrowError(/issueNumber does not match/);
  });

  test("rejects a symlinked sentinel file", () => {
    if (process.platform === "win32") return;
    const root = makeTempDir();
    const outside = makeTempDir();
    const real = path.join(outside, "sentinel.json");
    const root2 = makeTempDir();
    writeGuardSentinel(root2, input());
    writeFileSync(real, readFileSync(sentinelPathFor(root2, "run-1", "gate"), "utf8"));
    const target = sentinelPathFor(root, "run-1", "gate");
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(real, target);
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /symlink/,
    );
  });

  test("rejects broader than owner-only permissions", () => {
    if (process.platform === "win32") return;
    const root = makeTempDir();
    writeGuardSentinel(root, input());
    const target = sentinelPathFor(root, "run-1", "gate");
    chmodSync(target, 0o644);
    expect(() => verifyGuardSentinel(root, { runId: "run-1", stepId: "gate" })).toThrowError(
      /permissions/,
    );
  });
});
