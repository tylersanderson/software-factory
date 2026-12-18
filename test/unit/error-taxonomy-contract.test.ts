import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FactoryError, factoryErrorCode } from "../../src/index.js";

const errorsSource = readFileSync("src/core/errors.ts", "utf8");
const exportedCodes = [...errorsSource.matchAll(/\| "([A-Z_]+)"/g)].map((match) => match[1]!);

describe("error taxonomy contract", () => {
  test("every exported error code is documented in the README error contract", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(exportedCodes.length).toBeGreaterThan(0);
    for (const code of exportedCodes) {
      expect(readme, code).toContain(`\`${code}\``);
    }
  });

  test("shipped source paths do not throw unstructured plain errors outside documented invariants", () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(absolute);
        else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
      }
    };
    walk("src");
    const survivors: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (const [index, line] of lines.entries()) {
        if (!line.includes("throw new Error(")) continue;
        const context = lines.slice(Math.max(0, index - 4), index).join("\n");
        if (context.includes("Deliberate programmer invariant")) continue;
        survivors.push(`${file}:${index + 1}`);
      }
    }
    expect(survivors).toEqual([]);
  });

  test("factoryErrorCode round-trips structured errors", () => {
    for (const code of exportedCodes) {
      const error = new FactoryError(code as never, "probe");
      expect(factoryErrorCode(error)).toBe(code);
    }
  });
});
