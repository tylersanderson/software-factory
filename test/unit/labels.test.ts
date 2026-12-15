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
      JSON.stringify({ schemaVersion: 2, risk: { label: "risk:security" } }),
    );
    expect(factoryLabelsForProject(dir).some((label) => label.name === "risk:security")).toBe(true);
    expect(factoryLabelsForProject(dir).some((label) => label.name === "risk:high")).toBe(false);
  });
});
