import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_REF,
  validateConfig,
} from "../../src/core/config.js";

function exampleDirectories(): string[] {
  return readdirSync(path.resolve("examples"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.resolve("examples", entry.name, "factory.config.json")),
    )
    .map((entry) => entry.name)
    .sort();
}

describe("published examples", () => {
  test.each(exampleDirectories())("%s config is valid, current, and explained", (example) => {
    const rawText = readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8");
    const raw = JSON.parse(rawText) as Record<string, unknown>;
    expect(() => validateConfig(raw)).not.toThrow();
    if (raw.installMode === "linked") {
      expect(raw.$schema).toBe(FACTORY_CONFIG_LINKED_SCHEMA_REF);
    } else {
      expect(raw.$schema).toBe(FACTORY_CONFIG_SCHEMA_REF);
    }
    const readme = readFileSync(path.resolve("examples", example, "README.md"), "utf8");
    expect(readme.length).toBeGreaterThan(100);
    expect(readme).toContain("sfactory init` does **not** read this file");
    expect(readme).toContain("cp factory.config.json .factory/config.json");
  });

  test("node example verification exercises real example code without module-type warnings", () => {
    const packageJson = JSON.parse(
      readFileSync(path.resolve("examples/node-project/package.json"), "utf8"),
    ) as { type?: string };
    expect(packageJson.type).toBe("module");
    const testSource = readFileSync(
      path.resolve("examples/node-project/test/example.test.js"),
      "utf8",
    );
    expect(testSource).toContain("../src/example.js");
    expect(testSource).not.toContain("assert.equal(1 + 1, 2)");
  });
});
