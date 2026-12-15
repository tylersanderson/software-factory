import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";
import { evaluatePrCheckout, evaluatePrSetup } from "../../src/core/trust.js";

describe("PR setup trust policy", () => {
  test("never skips even for trusted-looking authors", () => {
    const config = validateConfig({
      schemaVersion: 2,
      worktree: { prSetup: "never", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrSetup(config, { authorLogin: "app/dependabot" })).toEqual({
      enabled: false,
      reason: "prSetup is never",
    });
  });

  test("trusted-authors requires exact login", () => {
    const config = validateConfig({
      schemaVersion: 2,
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
    const config = validateConfig({ schemaVersion: 2, worktree: { prSetup: "always" } });
    expect(evaluatePrSetup(config, {})).toEqual({ enabled: true });
  });
});

describe("PR checkout trust policy", () => {
  test("trusted-authors is the default and requires exact login", () => {
    const config = validateConfig({
      schemaVersion: 2,
      worktree: { trustedPrAuthors: ["app/dependabot"] },
    });
    expect(evaluatePrCheckout(config, { authorLogin: "app/dependabot" })).toEqual({
      enabled: true,
    });
    expect(evaluatePrCheckout(config, { authorLogin: "dependabot" })).toEqual({
      enabled: false,
      reason: "PR author is not in trustedPrAuthors: dependabot",
    });
  });

  test("explicit untrusted override does not override never", () => {
    const trusted = validateConfig({ schemaVersion: 2 });
    expect(evaluatePrCheckout(trusted, {}, { allowUntrusted: true })).toEqual({ enabled: true });
    const never = validateConfig({ schemaVersion: 2, worktree: { prCheckout: "never" } });
    expect(evaluatePrCheckout(never, {}, { allowUntrusted: true })).toEqual({
      enabled: false,
      reason: "prCheckout is never",
    });
  });

  test("any-author permits checkout independently of setup trust", () => {
    const config = validateConfig({ schemaVersion: 2, worktree: { prCheckout: "any-author" } });
    expect(evaluatePrCheckout(config, {})).toEqual({ enabled: true });
    expect(evaluatePrSetup(config, {})).toEqual({ enabled: false, reason: "prSetup is never" });
  });
});
