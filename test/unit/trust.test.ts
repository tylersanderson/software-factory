import { describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

import { evaluatePrCheckout, evaluatePrSetup } from "../../src/core/trust.js";

describe("PR setup trust policy", () => {
  test("never skips even for trusted-looking authors", () => {
    const config = validateConfig({
      worktree: { prSetup: "never", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrSetup(config, { authorLogin: "app/dependabot" })).toEqual({
      enabled: false,
      reason: "prSetup is never",
    });
  });

  test("trusted-authors requires the full GitHub login form case-insensitively", () => {
    const config = validateConfig({
      worktree: { prSetup: "trusted-authors", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrSetup(config, { authorLogin: "app/dependabot" })).toEqual({ enabled: true });
    expect(evaluatePrSetup(config, { authorLogin: "APP/Dependabot" })).toEqual({ enabled: true });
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
    const config = validateConfig({ worktree: { prSetup: "always" } });
    expect(evaluatePrSetup(config, {})).toEqual({ enabled: true });
  });
});

describe("PR checkout trust policy", () => {
  test("trusted-authors is the default and requires the full login form", () => {
    const config = validateConfig({
      worktree: { trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrCheckout(config, { authorLogin: "app/dependabot" })).toEqual({
      enabled: true,
    });
    expect(evaluatePrCheckout(config, { authorLogin: "APP/Dependabot" })).toEqual({
      enabled: true,
    });
    expect(evaluatePrCheckout(config, { authorLogin: "dependabot" })).toEqual({
      enabled: false,
      reason: "PR author is not in trustedPrAuthors: dependabot",
    });
  });

  test("untrusted authors require operator approval artifacts outside the trust layer", () => {
    const trusted = validateConfig({});
    expect(evaluatePrCheckout(trusted, {})).toEqual({
      enabled: false,
      reason: "PR author is not in trustedPrAuthors",
    });
    const never = validateConfig({ worktree: { prCheckout: "never" } });
    expect(evaluatePrCheckout(never, {})).toEqual({
      enabled: false,
      reason: "prCheckout is never",
    });
  });

  test("any-author permits checkout independently of setup trust", () => {
    const config = validateConfig({ worktree: { prCheckout: "any-author" } });
    expect(evaluatePrCheckout(config, {})).toEqual({ enabled: true });
    expect(evaluatePrSetup(config, {})).toEqual({ enabled: false, reason: "prSetup is never" });
  });
});
