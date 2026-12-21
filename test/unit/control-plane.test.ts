import { describe, expect, test } from "vitest";
import {
  classifyControlPlanePaths,
  findControlPlanePaths,
  isControlPlanePath,
} from "../../src/core/control-plane.js";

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
      "CLAUDE.local.md",
      "packages/app/AGENTS.override.md",
      "CODEOWNERS",
      "docs/CODEOWNERS",
      ".gitmodules",
      "packages/app/.gitattributes",
      ".mcp.json",
      "packages/app/.mcp.json",
      ".npmrc",
      "packages/app/.npmrc",
      ".yarnrc",
      ".yarnrc.yml",
      ".pnpmrc",
      "pnpm-workspace.yaml",
      ".bunfig.toml",
      ".cargo/config.toml",
      "packages/service/.cargo/config",
      ".envrc",
      ".mise.toml",
      "mise.toml",
      ".bazelrc",
      "WORKSPACE",
      "WORKSPACE.bazel",
      "MODULE.bazel",
      "CMakeLists.txt",
      "packages/native/CMakeLists.txt",
      "meson.build",
      "build.rs",
      "Rakefile",
      ".clinerules",
      ".roorules",
      ".github/instructions/security.md",
      ".github/prompts/review.prompt.md",
      ".github/agents/reviewer.agent.md",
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

  test("classifies matches into stable categories whose union exactly matches detection", () => {
    const paths = [
      "src/app.ts",
      ".github/workflows/ci.yml",
      "packages/app/AGENTS.md",
      "package.json",
      "packages/service/.cargo/config.toml",
      ".cargo/credentials.toml",
      ".github/dependabot.yml",
      ".vscode/settings.json",
      "packages/app/.mcp.json",
      "packages/service/.clinerules",
      "WORKSPACE.bazel",
      "MODULE.bazel",
    ];
    const classified = classifyControlPlanePaths(paths);
    expect(classified["ci-and-agent"]).toEqual([
      ".github/workflows/ci.yml",
      "packages/app/.mcp.json",
      "packages/app/AGENTS.md",
      "packages/service/.clinerules",
    ]);
    expect(classified["build-and-dependency"]).toEqual([
      ".cargo/credentials.toml",
      "MODULE.bazel",
      "WORKSPACE.bazel",
      "package.json",
      "packages/service/.cargo/config.toml",
    ]);
    expect(classified["repo-config"]).toEqual([".github/dependabot.yml", ".vscode/settings.json"]);
    expect(
      [
        ...classified["ci-and-agent"],
        ...classified["build-and-dependency"],
        ...classified["repo-config"],
      ].sort(),
    ).toEqual(findControlPlanePaths(paths));
  });
});
