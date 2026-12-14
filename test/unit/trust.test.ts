import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";
import { evaluatePrSetup } from "../../src/core/trust.js";

describe("PR setup trust policy", () => {
  test("never skips even for trusted-looking authors", () => {
    const config = validateConfig({
      schemaVersion: 1,
      worktree: { prSetup: "never", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrSetup(config, { authorLogin: "app/dependabot" })).toEqual({
      enabled: false,
      reason: "prSetup is never",
    });
  });

  test("trusted-authors requires exact login", () => {
    const config = validateConfig({
      schemaVersion: 1,
      worktree: { prSetup: "trusted-authors", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrSetup(config, { authorLogin: "app/dependabot" })).toEqual({ enabled: true });
    expect(evaluatePrSetup(config, { authorLogin: "dependabot" })).toEqual({
      enabled: false,
      reason: "PR author is not in trustedPrAuthors: dependabot",
    });
    expect(evaluatePrSetup(config, {})).toEqual({
      enabled: false,
      reason: "PR author is not in trustedPrAuthors",
    });
  });

  test("always is explicit opt-in", () => {
    const config = validateConfig({ schemaVersion: 1, worktree: { prSetup: "always" } });
    expect(evaluatePrSetup(config, {})).toEqual({ enabled: true });
  });
});
