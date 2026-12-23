import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_LIFECYCLE_LABELS,
  validateConfig,
  type FactoryConfig,
} from "../../src/core/config.js";
import { assessRiskPaths } from "../../src/core/risk.js";

function committedFactoryConfig(): FactoryConfig {
  const raw = JSON.parse(readFileSync(path.resolve(".factory/config.json"), "utf8")) as unknown;
  return validateConfig(raw);
}

const EXPECTED_RISK_PATHS = [
  ".factory/",
  ".agents/",
  ".devin/",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  "AGENTS.md",
  "src/cli/labels.ts",
  "src/cli/security-commands.ts",
  "src/core/config.ts",
  "src/core/guard.ts",
  "src/core/trust.ts",
  "src/core/control-plane.ts",
  "src/core/pr-approvals.ts",
  "src/core/issue-ownership.ts",
  "src/core/lifecycle.ts",
  "src/core/isolation.ts",
  "src/core/verification.ts",
  "src/core/risk.ts",
  "src/core/execution-sensitive.ts",
  "src/core/pr-inspection.ts",
  "src/core/session-context.ts",
  "src/core/process-env.ts",
  "src/core/setup-process.ts",
  "src/core/output-safety.ts",
  "src/core/fs-safety.ts",
  "src/core/git-hooks.ts",
  "src/core/*worktree*.ts",
  "src/agents/",
  "src/hooks/",
  "src/sync/",
  ".github/workflows/",
  "assets/hook-shim.mjs",
  "assets/skills/",
  "assets/templates/",
  "assets/schema/",
];

describe("self-hosted factory security policy", () => {
  test("committed factory config allows only the human operator to approve readiness", () => {
    const config = committedFactoryConfig();
    expect(config.security.readyApprovers).toEqual(["tylersanderson"]);
  });

  test("committed factory config declares focused high-risk paths", () => {
    const config = committedFactoryConfig();
    expect(config.risk.label).toBe("risk:high");
    expect(
      FACTORY_LIFECYCLE_LABELS.some(
        (label) => label.toLowerCase() === config.risk.label.toLowerCase(),
      ),
    ).toBe(false);
    expect(config.risk.paths).toEqual(EXPECTED_RISK_PATHS);
    for (const pattern of config.risk.paths) {
      expect(pattern).toMatch(/^[A-Za-z0-9._/*?-]+$/);
      expect(pattern.startsWith("/")).toBe(false);
      expect(pattern.includes("\\")).toBe(false);
    }
  });

  test("committed risk classifier matches guard changes but not unrelated documentation", () => {
    const config = committedFactoryConfig();
    expect(assessRiskPaths(["src/core/guard.ts"], config.risk.paths)).toEqual({
      highRisk: true,
      matches: [{ pattern: "src/core/guard.ts", paths: ["src/core/guard.ts"] }],
    });
    expect(assessRiskPaths(["docs/architecture.md"], config.risk.paths)).toEqual({
      highRisk: false,
      matches: [],
    });
  });

  test("committed risk classifier covers control-plane, worktree, hook, sync, workflow, and packaged authority paths", () => {
    const config = committedFactoryConfig();
    for (const filePath of [
      ".factory/config.json",
      ".agents/skills/factory-run/SKILL.md",
      ".devin/hooks.v1.json",
      ".github/CODEOWNERS",
      "AGENTS.md",
      "src/cli/labels.ts",
      "src/cli/security-commands.ts",
      "src/core/config.ts",
      "src/core/issue-ownership.ts",
      "src/core/worktree-mutation.ts",
      "src/core/pr-worktree.ts",
      "src/hooks/entrypoint.ts",
      "src/sync/sync-project.ts",
      ".github/workflows/ci.yml",
      "assets/skills/factory-run/SKILL.md",
      "assets/templates/AGENTS.factory.md",
      "assets/schema/factory-config.schema.json",
    ]) {
      expect(assessRiskPaths([filePath], config.risk.paths).highRisk, filePath).toBe(true);
    }
  });

  test("generated operating contract reflects the configured readiness approver", () => {
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    expect(context).toContain("ready-actor provenance: `tylersanderson`");
    expect(context).not.toContain("ready-actor provenance: optional/not configured");
  });

  test("generated operating contract lists every configured high-risk path", () => {
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    for (const pattern of committedFactoryConfig().risk.paths) {
      expect(context).toContain(`- \`${pattern}\``);
    }
  });
});
