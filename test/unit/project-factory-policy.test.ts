import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";

describe("self-hosted factory security policy", () => {
  test("committed factory config allows only the human operator to approve readiness", () => {
    const raw = JSON.parse(readFileSync(path.resolve(".factory/config.json"), "utf8")) as unknown;
    const config = validateConfig(raw);
    expect(config.security.readyApprovers).toEqual(["tylersanderson"]);
  });

  test("generated operating contract reflects the configured readiness approver", () => {
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    expect(context).toContain("ready-approval provenance: `tylersanderson`");
    expect(context).not.toContain("ready-approval provenance: optional/not configured");
  });
});
