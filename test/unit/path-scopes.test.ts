import { describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";
import { selectPathScopes } from "../../src/core/path-scopes.js";

function scopes(input: Record<string, unknown>) {
  return validateConfigRaw({ schemaVersion: 1, pathScopes: input }).pathScopes;
}

describe("path scope selection", () => {
  test("uses the longest matching prefix for each file and groups distinct scopes deterministically", () => {
    const configured = scopes({
      packages: { verifyCommand: { shellCommand: "verify packages" } },
      "packages/app": { verifyCommand: { shellCommand: "verify app" } },
      "packages/api": { verifyCommand: { shellCommand: "verify api" } },
    });

    const selection = selectPathScopes(configured, [
      "README.md",
      "packages/app/src/index.ts",
      "packages/api/test.ts",
      "packages/shared/util.ts",
      "packages/application/not-in-app-scope.ts",
    ]);

    expect(selection.fallback).toBe(false);
    expect(selection.scopes.map((scope) => scope.prefix)).toEqual([
      "packages",
      "packages/api",
      "packages/app",
    ]);
    expect(selection.scopes[0]?.matchedFiles).toEqual([
      "packages/application/not-in-app-scope.ts",
      "packages/shared/util.ts",
    ]);
    expect(selection.scopes[1]?.matchedFiles).toEqual(["packages/api/test.ts"]);
    expect(selection.scopes[2]?.matchedFiles).toEqual(["packages/app/src/index.ts"]);
    expect(selection.unmatchedFiles).toEqual(["README.md"]);
  });

  test("matches an exact prefix path as well as descendants", () => {
    const configured = scopes({
      "packages/app": { verifyCommand: { shellCommand: "verify app" } },
    });
    const selection = selectPathScopes(configured, ["packages/app"]);
    expect(selection.fallback).toBe(false);
    expect(selection.scopes[0]?.matchedFiles).toEqual(["packages/app"]);
  });

  test("matches prefixes using documented Unicode and case normalization", () => {
    const configured = scopes({
      "packages/café": { verifyCommand: { shellCommand: "verify cafe" } },
    });

    const selection = selectPathScopes(configured, ["PACKAGES/cafe\u0301/src/index.ts"]);

    expect(selection.fallback).toBe(false);
    expect(selection.scopes[0]?.prefix).toBe("packages/café");
    expect(selection.scopes[0]?.matchedFiles).toEqual(["PACKAGES/cafe\u0301/src/index.ts"]);
  });

  test("falls back to the root command when there are no files or no scope matches", () => {
    const configured = scopes({
      "packages/app": { verifyCommand: { shellCommand: "verify app" } },
    });
    for (const files of [[], ["docs/README.md"]]) {
      const selection = selectPathScopes(configured, files);
      expect(selection.fallback).toBe(true);
      expect(selection.scopes).toEqual([]);
    }
  });
});
