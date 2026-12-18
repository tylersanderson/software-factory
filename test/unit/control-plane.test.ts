import { describe, expect, test } from "vitest";
import { findControlPlanePaths, isControlPlanePath } from "../../src/core/control-plane.js";

describe("control-plane path detection", () => {
  test("detects agent instruction, hook, and automation paths", () => {
    for (const file of [
      ".factory/config.json",
      ".factory/runtime/hooks/guard-exec.js",
      ".devin/hooks.v1.json",
      ".claude/settings.json",
      ".agents/skills/factory-run/SKILL.md",
      ".githooks/post-checkout",
      ".github/workflows/ci.yml",
      ".github/copilot-instructions.md",
      ".github/CODEOWNERS",
      ".github/dependabot.yml",
      ".github/codeql/codeql-config.yml",
      ".husky/pre-commit",
      ".pre-commit-config.yaml",
      "lefthook.yml",
      ".cursor/rules/test.mdc",
      ".windsurf/rules/test.md",
      ".codex/hooks.json",
      ".gemini/settings.json",
      ".kiro/skills/example/SKILL.md",
      "GEMINI.md",
      ".gitlab-ci.yml",
      "azure-pipelines.yml",
      "package.json",
      "package-lock.json",
      "packages/app/package.json",
      ".github/renovate.json",
      "renovate.json5",
      "packages/service/Taskfile.yml",
      "gradlew",
      "gradle/wrapper/gradle-wrapper.properties",
      "mvnw.cmd",
      "packages/python/setup.py",
      "services/api/compose.yaml",
      "requirements.txt",
      "Cargo.toml",
      "AGENTS.md",
      "packages/app/AGENTS.md",
      "CLAUDE.md",
    ]) {
      expect(isControlPlanePath(file), file).toBe(true);
    }
  });

  test("normalizes separators, leading dot segments, and case", () => {
    expect(isControlPlanePath(".\\.devin\\hooks.v1.json")).toBe(true);
    expect(isControlPlanePath("Packages/App/agents.md")).toBe(true);
  });

  test("does not flag ordinary source files", () => {
    for (const file of [
      "src/factory/config.ts",
      "docs/agents-notes.md",
      ".github/ISSUE_TEMPLATE/bug.yml",
    ]) {
      expect(isControlPlanePath(file), file).toBe(false);
    }
  });

  test("returns sorted unique matches", () => {
    expect(
      findControlPlanePaths(["src/x.ts", ".devin/hooks.v1.json", ".devin/hooks.v1.json"]),
    ).toEqual([".devin/hooks.v1.json"]);
  });
});
