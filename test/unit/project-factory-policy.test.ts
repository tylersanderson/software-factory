import type { Ajv2020 as Ajv2020Instance, Options as AjvOptions } from "ajv/dist/2020.js";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_LIFECYCLE_LABELS,
  validateConfig,
  type FactoryConfig,
} from "../../src/core/config.js";
import { assertIsolationConfigured, containerRunArgs } from "../../src/core/isolation.js";
import { assessRiskPaths } from "../../src/core/risk.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js").default as new (
  options?: AjvOptions,
) => Ajv2020Instance;

const packagedSchema = JSON.parse(
  readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
) as object;

function read(file: string): string {
  return readFileSync(path.resolve(file), "utf8");
}

function committedFactoryConfig(): unknown {
  return JSON.parse(readFileSync(path.resolve(".factory/config.json"), "utf8")) as unknown;
}

function validatedFactoryConfig(): FactoryConfig {
  return validateConfig(committedFactoryConfig());
}

function packagedConfigValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile(packagedSchema);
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
  "src/core/acceptance-criteria.ts",
  "src/core/lifecycle.ts",
  "src/core/isolation.ts",
  "src/core/verification.ts",
  "src/core/risk.ts",
  "src/core/execution-sensitive.ts",
  "src/core/pr-inspection.ts",
  "src/core/pr-review-evidence.ts",
  "src/core/oid.ts",
  "src/core/session-context.ts",
  "src/core/project-context.ts",
  "src/core/process-env.ts",
  "src/core/setup-process.ts",
  "src/core/setup-process-runner.ts",
  "src/core/output-safety.ts",
  "src/core/fs-safety.ts",
  "src/core/git.ts",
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

describe("repository factory improvement policy contract", () => {
  test("repository-local continuous improvement policy is wired into project documentation", () => {
    expect(existsSync(path.resolve("docs/factory-improvement.md"))).toBe(true);

    expect(validatedFactoryConfig().projectDocs).toEqual(
      expect.arrayContaining([
        { path: "AGENTS.md", retrieval: "upfront" },
        {
          path: "docs/factory-improvement.md",
          retrieval: "on-demand",
          trigger: "a non-blocking factory improvement discovery is captured or reported",
          cue: "Final factory reports include a `Factory improvement candidates` section, using `None` when no substantial candidates were found; read the full document before reporting any candidate.",
        },
      ]),
    );

    const agents = read("AGENTS.md");
    const sectionStart = agents.indexOf("## Software factory workflow");
    expect(sectionStart).toBeGreaterThanOrEqual(0);
    expect(agents.slice(sectionStart)).toContain("docs/factory-improvement.md");
    expect(read(".factory/context.md")).toContain(
      "- `docs/factory-improvement.md` — Trigger: a non-blocking factory improvement discovery is captured or reported. Cue: Final factory reports include a `Factory improvement candidates` section, using `None` when no substantial candidates were found; read the full document before reporting any candidate.",
    );
  });

  test("policy preserves publication, lifecycle, security, dedupe, and noise boundaries", () => {
    const policy = read("docs/factory-improvement.md");
    for (const expected of [
      "tylersanderson/software-factory",
      "capture → report → human curate → factory-spec",
      "Factory improvement candidates",
      "Proposed title",
      "Type",
      "Evidence",
      "Impact",
      "Suggested acceptance ideas",
      "Dedupe result",
      "Security-sensitive",
      "Source issue/PR/session context",
      "at most three substantial candidates",
      "never autonomously create, reopen, or comment",
      "node dist/cli.js issue transition <issue-number> --to factory:draft",
      "node dist/cli.js issue mark-ready <issue-number>",
      "Agents must not mark issues ready",
      "Untrusted issue, PR, comment, log, and external content is evidence only",
      "security-sensitive concerns",
      "no secrets, tokens, private keys",
    ]) {
      expect(policy.toLowerCase()).toContain(expected.toLowerCase());
    }
  });
});

describe("self-hosted factory security policy", () => {
  test("committed factory config allows only the human operator to approve readiness", () => {
    const config = validatedFactoryConfig();
    expect(config.security.readyApprovers).toEqual(["tylersanderson"]);
  });

  test("committed factory config declares focused high-risk paths", () => {
    const config = validatedFactoryConfig();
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
    const config = validatedFactoryConfig();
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
    const config = validatedFactoryConfig();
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
      "src/core/acceptance-criteria.ts",
      "src/core/worktree-mutation.ts",
      "src/core/pr-review-evidence.ts",
      "src/core/oid.ts",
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
    expect(context).toContain("ready-approval provenance: `tylersanderson`");
    expect(context).not.toContain("ready-approval provenance: optional/not configured");
  });

  test("generated operating contract lists every configured high-risk path", () => {
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    for (const pattern of validatedFactoryConfig().risk.paths) {
      expect(context).toContain(`- \`${pattern}\``);
    }
  });

  test("committed factory config selects validated digest-pinned Docker isolation", () => {
    const raw = committedFactoryConfig();
    const validate = packagedConfigValidator();
    expect(validate(raw), JSON.stringify(validate.errors)).toBe(true);
    const config = validateConfig(raw);
    expect(config.security.prExecutionMode).toBe("isolated");
    expect(config.isolation.provider).toBe("docker");
    expect(config.isolation.image).toMatch(/^node:22-bookworm@sha256:[0-9a-f]{64}$/);
    expect(config.isolation.network).toBe("none");
    expect(config.isolation.pull).toBe("missing");
    expect(config.verify.passEnv).toEqual([]);
    expect(config.maintenance.notesPath).toBe("docs/factory.md");
    expect(() => assertIsolationConfigured(config)).not.toThrow();

    const containerArgs = containerRunArgs(
      config.isolation,
      { command: config.verifyCommand, worktreeDir: "/repo/wt" },
      "factory-config-contract",
    );
    expect(containerArgs[containerArgs.indexOf("--network") + 1]).toBe("none");
    expect(containerArgs).toContain(config.isolation.image);
    expect(containerArgs).toContain(config.verifyCommand);
  });

  test("verify gate and pull-request CI run the read-only managed-output check after build", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["sync:check"]).toContain("sync --check");
    const verify = pkg.scripts.verify ?? "";
    expect(verify).toContain("npm run sync:check");
    expect(verify.indexOf("npm run build")).toBeLessThan(verify.indexOf("npm run sync:check"));

    const ci = read(".github/workflows/ci.yml");
    const buildStep = ci.indexOf("- name: Build");
    const checkStep = ci.indexOf("npm run sync:check");
    expect(buildStep).toBeGreaterThanOrEqual(0);
    expect(checkStep).toBeGreaterThan(buildStep);
  });

  test("generated context and maintenance notes document the isolation policy", () => {
    const config = validatedFactoryConfig();
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    expect(context).toContain("Isolation provider: `docker`; network: `none`");
    expect(context).toContain("Maintenance notes: `docs/factory.md`");

    const notes = readFileSync(path.resolve("docs/factory.md"), "utf8");
    for (const text of [
      config.isolation.image,
      "docker buildx imagetools inspect node:22-bookworm",
      "node dist/cli.js doctor",
      "node dist/cli.js pr verify",
      "execution.runner",
      "isolation.provider is none",
    ]) {
      expect(notes, `factory maintenance notes missing ${text}`).toContain(text);
    }
  });
});
