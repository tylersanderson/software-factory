import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, test } from "vitest";

const scriptPath = path.resolve(process.cwd(), "scripts/measure-guard-latency.mjs");
const fixtureCommandFragments = [
  "git status --short",
  "git commit -m measurement",
  "gh pr merge 1",
  "git push origin main",
  "bash -c",
];

function runMeasurement(args: string[] = []) {
  return spawnSync(process.execPath, [scriptPath, "--iterations", "1", "--warmup", "0", ...args], {
    encoding: "utf8",
  });
}

describe("guard latency measurement harness", () => {
  test("produces offline duration samples by command class without exposing command lines", () => {
    const result = runMeasurement(["--json"]);
    expect(result.error).toBeUndefined();
    expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
    expect(result.stderr).toBe("");
    const payload = JSON.parse(result.stdout) as {
      schemaVersion: number;
      type: string;
      iterations: number;
      baseline: { class: string; durationsMs: number[] };
      layers: {
        name: string;
        results: {
          class: string;
          expected: string;
          observed: string;
          ok: boolean;
          durationsMs: number[];
          statsMs: { min: number; median: number; p95: number; max: number };
        }[];
      }[];
    };
    expect(payload.schemaVersion).toBe(1);
    expect(payload.type).toBe("sfactory.guard-latency");
    expect(payload.iterations).toBe(1);
    expect(payload.baseline.class).toBe("node-process-startup");
    expect(payload.baseline.durationsMs).toHaveLength(1);
    expect(payload.layers.map((layer) => layer.name)).toEqual([
      "static-evaluation",
      "in-process-hook",
      "end-to-end-hook",
    ]);

    const expectedClasses = [
      "allow.read-only",
      "allow.branch-sensitive",
      "deny.merge",
      "deny.protected-push",
      "allow.nested-depth-limit",
      "deny.nested-over-limit",
    ];
    for (const layer of payload.layers) {
      expect(layer.results.map((entry) => entry.class)).toEqual(expectedClasses);
      for (const entry of layer.results) {
        expect(entry.ok, `${layer.name}/${entry.class}`).toBe(true);
        expect(entry.observed).toBe(entry.expected);
        expect(entry.durationsMs).toHaveLength(1);
        expect(entry.durationsMs[0]).toBeGreaterThanOrEqual(0);
        expect(entry.statsMs.min).toBeGreaterThanOrEqual(0);
        expect(entry.statsMs.median).toBeGreaterThanOrEqual(entry.statsMs.min);
        expect(entry.statsMs.max).toBeGreaterThanOrEqual(entry.statsMs.median);
        expect(entry.statsMs.p95).toBeGreaterThanOrEqual(entry.statsMs.median);
      }
    }

    for (const fragment of fixtureCommandFragments) {
      expect(result.stdout).not.toContain(fragment);
    }
  });

  test("human output summarizes measurements without exposing command lines", () => {
    const result = runMeasurement();
    expect(result.error).toBeUndefined();
    expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Guard latency measurement");
    expect(result.stdout).toContain("allow.nested-depth-limit");
    expect(result.stdout).toContain("--json");
    for (const fragment of fixtureCommandFragments) {
      expect(result.stdout).not.toContain(fragment);
    }
  });
});
