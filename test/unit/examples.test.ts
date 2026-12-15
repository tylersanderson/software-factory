import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";

describe("published examples", () => {
  test.each(["node-project", "non-node-project"])("%s config is valid", (example) => {
    const raw = JSON.parse(
      readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8"),
    ) as unknown;
    expect(() => validateConfig(raw)).not.toThrow();
  });
});
