import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FACTORY_LABELS } from "../../src/cli/labels.js";

function read(file: string): string {
  return readFileSync(path.resolve(file), "utf8");
}

function formElement(content: string, id: string): string {
  const section = content
    .split(/\n(?= {2}- type: )/)
    .find((candidate) => candidate.includes(`\n    id: ${id}\n`));
  if (!section) throw new Error(`missing issue form element: ${id}`);
  return section;
}

describe("community metadata contract", () => {
  test("required community health files exist and define their boundaries", () => {
    for (const file of [
      "CODE_OF_CONDUCT.md",
      "CONTRIBUTING.md",
      "SECURITY.md",
      "SUPPORT.md",
      "MAINTAINERS.md",
      "CHANGELOG.md",
    ]) {
      expect(existsSync(path.resolve(file)), file).toBe(true);
    }

    expect(read("SUPPORT.md")).toContain("best-effort");
    expect(read("SUPPORT.md")).toContain("no guaranteed response time");
    expect(read("MAINTAINERS.md")).toContain("@tylersanderson");
    expect(read("MAINTAINERS.md")).toContain("human-only merge boundary");
    expect(read("MAINTAINERS.md")).toContain("GitHub private vulnerability reporting is enabled");
  });

  test("conduct reporting is private, explicit, confidential, and enforceable", () => {
    const conduct = read("CODE_OF_CONDUCT.md");
    for (const expected of [
      "https://github.com/tylersanderson/software-factory/security/advisories/new",
      "[conduct]",
      "Scope",
      "Expected behavior",
      "Reporting",
      "confidential",
      "Temporary restriction",
      "Permanent restriction",
      "Response and appeals",
      "Contributor Covenant",
    ]) {
      expect(conduct).toContain(expected);
    }
    expect(conduct).toContain("no separate email address is published");
    expect(conduct).toContain("Do not open a public issue");
  });

  test("security reporting includes scope, disclosure, safe harbor, and honest response expectations", () => {
    const security = read("SECURITY.md");
    for (const expected of [
      "https://github.com/tylersanderson/software-factory/security/advisories/new",
      "template=security-contact.yml",
      "Examples of issues in scope",
      "Examples generally out of scope",
      "acknowledge reports within 7 days",
      "initial triage decision within 14 days",
      "cannot guarantee a formal service-level agreement",
      "coordinated",
      "Safe harbor for good-faith research",
      "Threat model summary",
    ]) {
      expect(security).toContain(expected);
    }
    expect(security).toContain("accident prevention only");
    expect(security).not.toContain("contact the maintainer through the contact information");
  });

  test("contributor guide covers hardened setup, verification, safety, changelog, and PR expectations", () => {
    const contributing = read("CONTRIBUTING.md");
    for (const expected of [
      "npm ci --ignore-scripts --no-audit --no-fund",
      "npm run verify",
      "npm run test:pack",
      "Architecture boundaries",
      "Safety invariants",
      "offline and deterministic",
      "CHANGELOG.md",
      "zero runtime dependencies",
      "Conventional-Commit-style PR titles",
      "must not merge",
    ]) {
      expect(contributing).toContain(expected);
    }
  });
});

describe("community intake template contract", () => {
  test("root issue templates dogfood factory lifecycle and type labels", () => {
    expect(read(".github/ISSUE_TEMPLATE/bug.yml")).toContain('labels: ["factory:draft", "bug"]');
    expect(read(".github/ISSUE_TEMPLATE/feature.yml")).toContain(
      'labels: ["factory:draft", "enhancement"]',
    );
    expect(read(".github/ISSUE_TEMPLATE/maintenance.yml")).toContain(
      'labels: ["factory:draft", "maintenance"]',
    );
    expect(read(".github/ISSUE_TEMPLATE/security-contact.yml")).toContain(
      'labels: ["factory:draft", "maintenance"]',
    );
    expect(read(".github/ISSUE_TEMPLATE/config.yml")).toContain("blank_issues_enabled: false");
    expect(read(".github/ISSUE_TEMPLATE/config.yml")).toContain("security/advisories/new");
  });

  test("security fallback template is minimal and prohibits vulnerability details", () => {
    const template = read(".github/ISSUE_TEMPLATE/security-contact.yml");
    expect(template).toContain(
      "Use this form only when the private vulnerability reporting link is unavailable",
    );
    expect(template).toContain("Do not include vulnerability details");
    expect(template).toContain(
      "I am only reporting that the private reporting channel is unavailable",
    );
    expect(formElement(template, "context")).toContain("required: false");
    expect(formElement(template, "acknowledgement")).toContain("required: true");
  });

  test("root templates collect actionable evidence and safety context", () => {
    const bug = read(".github/ISSUE_TEMPLATE/bug.yml");
    for (const id of ["version", "environment", "area", "behavior", "expected", "reproduction"]) {
      expect(bug).toContain(`id: ${id}`);
    }
    expect(bug).toContain("I removed secrets, private keys, tokens");
    for (const requiredField of [
      "version",
      "environment",
      "area",
      "behavior",
      "expected",
      "reproduction",
    ]) {
      expect(formElement(bug, requiredField)).toContain("required: true");
    }
    expect(bug.match(/required: true/g)?.length ?? 0).toBeGreaterThanOrEqual(8);

    const feature = read(".github/ISSUE_TEMPLATE/feature.yml");
    for (const id of ["problem", "proposal", "acceptance", "constraints", "security"]) {
      expect(feature).toContain(`id: ${id}`);
    }
    for (const template of [bug, feature]) {
      expect(template).toContain("factory-acceptance-criteria");
      expect(template).toContain("must not execute verification values automatically");
    }

    const maintenance = read(".github/ISSUE_TEMPLATE/maintenance.yml");
    for (const id of ["task", "reason", "scope", "evidence", "risk"]) {
      expect(maintenance).toContain(`id: ${id}`);
    }
  });

  test("packaged templates apply lifecycle and type labels including maintenance", () => {
    expect(read("assets/templates/github/ISSUE_TEMPLATE/factory-bug.yml")).toContain(
      'labels: ["factory:draft", "bug"]',
    );
    expect(read("assets/templates/github/ISSUE_TEMPLATE/factory-feature.yml")).toContain(
      'labels: ["factory:draft", "enhancement"]',
    );
    expect(read("assets/templates/github/ISSUE_TEMPLATE/factory-maintenance.yml")).toContain(
      'labels: ["factory:draft", "maintenance"]',
    );
  });

  test("packaged templates require usable evidence rather than one-line reports", () => {
    const bug = read("assets/templates/github/ISSUE_TEMPLATE/factory-bug.yml");
    for (const id of ["behavior", "expected", "reproduction", "impact"]) {
      expect(bug).toContain(`id: ${id}`);
    }
    expect(bug).toContain("Redact secrets and private data");

    const feature = read("assets/templates/github/ISSUE_TEMPLATE/factory-feature.yml");
    for (const id of [
      "goal",
      "context",
      "compatibility",
      "security",
      "proposal",
      "acceptance",
      "alternatives",
    ]) {
      expect(feature).toContain(`id: ${id}`);
    }
    for (const template of [bug, feature]) {
      expect(template).toContain("factory-acceptance-criteria");
      expect(template).toContain("must not execute verification values automatically");
    }

    const maintenance = read("assets/templates/github/ISSUE_TEMPLATE/factory-maintenance.yml");
    for (const id of ["task", "reason", "scope", "evidence", "risk"]) {
      expect(maintenance).toContain(`id: ${id}`);
    }
  });

  test("root and packaged pull request templates require verification, security impact, and risk classification", () => {
    for (const file of [
      ".github/PULL_REQUEST_TEMPLATE.md",
      "assets/templates/github/PULL_REQUEST_TEMPLATE.md",
    ]) {
      const template = read(file);
      expect(template).toContain("## Summary");
      expect(template).toMatch(/## (Approach|Acceptance criteria)/);
      expect(template).toContain("## Verification");
      expect(template).toContain("Compatibility");
      expect(template).toContain("Security and trust impact");
      expect(template).toContain("## Risk");
      expect(template).toContain("high-risk");
      expect(template).toContain("## Notes for reviewer");
    }
    expect(read(".github/PULL_REQUEST_TEMPLATE.md")).toContain("npm run verify");
  });

  test("packaged template type labels exist in factory label bootstrap", () => {
    const labelNames = new Set(FACTORY_LABELS.map((label) => label.name));
    for (const file of [
      "assets/templates/github/ISSUE_TEMPLATE/factory-bug.yml",
      "assets/templates/github/ISSUE_TEMPLATE/factory-feature.yml",
      "assets/templates/github/ISSUE_TEMPLATE/factory-maintenance.yml",
    ]) {
      const labelsLine = read(file).match(/^labels: \[([^\]]+)\]$/m)?.[1] ?? "";
      const labels = [...labelsLine.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
      expect(labels.length, `${file} labels`).toBeGreaterThan(0);
      for (const label of labels) expect(labelNames.has(label), label).toBe(true);
    }
    expect(labelNames.has("maintenance")).toBe(true);
  });

  test("CODEOWNERS covers default ownership, community intake, packaged control plane, and high-risk runtime areas", () => {
    const codeowners = read(".github/CODEOWNERS");
    for (const pattern of [
      "* @tylersanderson",
      "/.github/ISSUE_TEMPLATE/",
      "/.github/PULL_REQUEST_TEMPLATE.md",
      "/AGENTS.md",
      "/CONTRIBUTING.md",
      "/CODE_OF_CONDUCT.md",
      "/SUPPORT.md",
      "/MAINTAINERS.md",
      "/CHANGELOG.md",
      "/assets/skills/",
      "/assets/templates/",
      "/assets/schema/",
      "/src/hooks/",
      "/src/sync/",
      "/src/core/guard.ts",
      "/src/core/control-plane.ts",
      "/src/core/worktree.ts",
      "/src/core/trust.ts",
      "/src/core/process-env.ts",
      "/src/core/output-safety.ts",
      "/src/core/fs-safety.ts",
      "/src/core/git-hooks.ts",
    ]) {
      expect(codeowners).toContain(pattern);
    }
  });
});

describe("repository factory improvement policy contract", () => {
  test("repository-local continuous improvement policy is wired into project documentation", () => {
    expect(existsSync(path.resolve("docs/factory-improvement.md"))).toBe(true);

    const config = JSON.parse(read(".factory/config.json")) as { projectDocs?: string[] };
    expect(config.projectDocs).toEqual(
      expect.arrayContaining(["AGENTS.md", "docs/factory-improvement.md"]),
    );

    const agents = read("AGENTS.md");
    const factorySection = agents.slice(agents.indexOf("## Software factory workflow"));
    expect(factorySection).toContain("docs/factory-improvement.md");
    expect(read(".factory/context.md")).toContain("- `docs/factory-improvement.md`");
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

describe("package transparency contract", () => {
  test("CHANGELOG is part of the explicit npm artifact inclusion policy", () => {
    const packageJson = JSON.parse(read("package.json")) as { files: string[] };
    expect(packageJson.files).toContain("CHANGELOG.md");
    expect(read("scripts/release-artifact-utils.mjs")).toContain('"CHANGELOG.md"');
    expect(read("scripts/release-artifact-utils.mjs")).toContain('"package/CHANGELOG.md"');
    expect(read("docs/publishing.md")).toContain("`CHANGELOG.md`");
  });
});
