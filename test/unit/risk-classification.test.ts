import { describe, expect, test } from "vitest";
import { assessExecutionSensitivePaths } from "../../src/core/execution-sensitive.js";
import { assessRiskPaths, pathMatchesRiskPattern } from "../../src/core/risk.js";

describe("risk pattern classification", () => {
  test("matches exact paths, directory prefixes, and glob shapes deterministically", () => {
    expect(pathMatchesRiskPattern("src/auth.ts", "src/auth.ts")).toBe(true);
    expect(pathMatchesRiskPattern("src/auth.ts", "src/auth.ts.bak")).toBe(false);
    expect(pathMatchesRiskPattern("src/auth/", "src/auth/login.ts")).toBe(true);
    expect(pathMatchesRiskPattern("src/**/*.ts", "src/auth/nested/login.ts")).toBe(true);
    expect(pathMatchesRiskPattern("src/*.ts", "src/auth/nested/login.ts")).toBe(false);
    expect(pathMatchesRiskPattern("config/prod?.yaml", "config/prod1.yaml")).toBe(true);
  });

  test("aggregates unique sorted path matches per pattern", () => {
    const result = assessRiskPaths(
      ["src/auth.ts", "src/auth.ts", "src/other.ts", "secrets/prod.pem"],
      ["src/*.ts", "secrets/"],
    );
    expect(result.highRisk).toBe(true);
    expect(result.matches).toEqual([
      { pattern: "src/*.ts", paths: ["src/auth.ts", "src/other.ts"] },
      { pattern: "secrets/", paths: ["secrets/prod.pem"] },
    ]);
  });

  test("does not treat partial filenames as exact matches", () => {
    const result = assessRiskPaths(["src/auth.ts.bak"], ["src/auth.ts"]);
    expect(result.highRisk).toBe(false);
    expect(result.matches).toEqual([]);
  });
});

describe("execution-sensitive classification", () => {
  test("detects dependency, build, CI, hook, and executable tool configuration paths", () => {
    const matches = assessExecutionSensitivePaths([
      "package.json",
      "packages/app/pnpm-lock.yaml",
      ".github/workflows/ci.yml",
      ".husky/pre-commit",
      "scripts/build.js",
      "vitest.config.ts",
      "Makefile",
      "services/api/Taskfile.yml",
      "gradlew",
      ".github/renovate.json",
      ".npmrc",
      "packages/app/.yarnrc.yml",
      ".cargo/config.toml",
      ".envrc",
      ".mise.toml",
      "CMakeLists.txt",
      "build.rs",
      "Rakefile",
      ".gitmodules",
      ".gitattributes",
      ".mcp.json",
    ]);
    expect(matches.map((match) => match.path)).toEqual([
      "package.json",
      "packages/app/pnpm-lock.yaml",
      ".github/workflows/ci.yml",
      ".husky/pre-commit",
      "scripts/build.js",
      "vitest.config.ts",
      "Makefile",
      "services/api/Taskfile.yml",
      "gradlew",
      ".github/renovate.json",
      ".npmrc",
      "packages/app/.yarnrc.yml",
      ".cargo/config.toml",
      ".envrc",
      ".mise.toml",
      "CMakeLists.txt",
      "build.rs",
      "Rakefile",
      ".gitmodules",
      ".gitattributes",
      ".mcp.json",
    ]);
  });

  test("does not classify ordinary source or documentation as execution-sensitive", () => {
    expect(
      assessExecutionSensitivePaths(["src/index.ts", "docs/build-notes.md", "README.md"]),
    ).toEqual([]);
  });
});
