import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryLabelsForProject } from "../../src/cli/labels.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("factoryLabelsForProject", () => {
  test("uses the configured high-risk label", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-labels-test-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, ".factory"), { recursive: true });
    writeFileSync(
      path.join(dir, ".factory", "config.json"),
      JSON.stringify({ schemaVersion: 1, risk: { label: "risk:security" } }),
    );
    expect(factoryLabelsForProject(dir).some((label) => label.name === "risk:security")).toBe(true);
    expect(factoryLabelsForProject(dir).some((label) => label.name === "risk:high")).toBe(false);
  });

  test("bootstraps maintenance as a type label without changing lifecycle labels", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-labels-test-"));
    dirs.push(dir);
    const labels = factoryLabelsForProject(dir);
    expect(labels.some((label) => label.name === "maintenance")).toBe(true);
    expect(labels.some((label) => label.name === "bug")).toBe(true);
    expect(labels.some((label) => label.name === "enhancement")).toBe(true);
    expect(labels.some((label) => label.name === "factory:ready")).toBe(true);
    const failed = labels.find((label) => label.name === "factory:failed");
    expect(failed?.kind).toBe("lifecycle");
  });
});
