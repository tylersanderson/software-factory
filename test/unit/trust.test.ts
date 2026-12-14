import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";
import { shouldRunPrSetup } from "../../src/core/trust.js";

describe("PR setup trust policy", () => {
  test("never skips even for trusted-looking authors", () => {
    const config = validateConfig({
      schemaVersion: 1,
      worktree: { prSetup: "never", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(shouldRunPrSetup(config, { authorLogin: "app/dependabot" })).toBe(false);
  });

  test("trusted-authors requires exact login", () => {
    const config = validateConfig({
      schemaVersion: 1,
      worktree: { prSetup: "trusted-authors", trustedPrAuthors: ["app/dependabot"] },
    });
    expect(shouldRunPrSetup(config, { authorLogin: "app/dependabot" })).toBe(true);
    expect(shouldRunPrSetup(config, { authorLogin: "dependabot" })).toBe(false);
    expect(shouldRunPrSetup(config, {})).toBe(false);
  });

  test("always is explicit opt-in", () => {
    const config = validateConfig({ schemaVersion: 1, worktree: { prSetup: "always" } });
    expect(shouldRunPrSetup(config, {})).toBe(true);
  });
});
