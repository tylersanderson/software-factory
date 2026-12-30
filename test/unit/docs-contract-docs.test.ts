import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  expectRelativeMarkdownLinksExist,
  markdownFiles,
  readme,
} from "../helpers/docs-contract.js";

describe("documentation domain contracts", () => {
  test("README and release docs expose the canonical compatibility policy", () => {
    const docs = readme();
    expect(docs).toContain("docs/compatibility.md");
    expect(docs).toContain("Pre-1.0 compatibility");
    expect(docs).toContain("exact-version pinning");
    const compatibility = readFileSync(path.resolve("docs/compatibility.md"), "utf8");
    for (const text of [
      "Minor versions may contain intentional breaking changes",
      "machine JSON",
      "Skills/prompt workflow semantics",
      "byte-for-byte generated output is not a stability promise",
      "requires exactly",
      "schemaVersion",
      "retained for at least one minor release when feasible",
      "vendored hook-runtime input compatibility",
      "additive input forms",
      "explicit runtime compatibility boundary",
    ]) {
      expect(compatibility.toLowerCase()).toContain(text.toLowerCase());
    }
    const publishing = readFileSync(path.resolve("docs/publishing.md"), "utf8");
    expect(publishing).toContain("machine-readable JSON envelopes");
    expect(publishing).toContain("skill/prompt workflow semantics");
    expect(publishing).toContain("compatibility.md");
    const pullRequestTemplate = readFileSync(
      path.resolve(".github/PULL_REQUEST_TEMPLATE.md"),
      "utf8",
    );
    expect(pullRequestTemplate).toContain("Breaking-change impact explicitly considered");
    expect(pullRequestTemplate).toContain("Skill/prompt workflow impact explicitly considered");
  });

  test("documentation relative links resolve", () => {
    const files = [
      path.resolve("README.md"),
      path.resolve("CONTRIBUTING.md"),
      path.resolve("SUPPORT.md"),
      path.resolve("MAINTAINERS.md"),
      path.resolve("SECURITY.md"),
      path.resolve("CODE_OF_CONDUCT.md"),
      ...markdownFiles("docs"),
      ...markdownFiles("examples"),
    ];
    for (const file of files) expectRelativeMarkdownLinksExist(file);
  });

  test("cross-platform support boundaries stay documented", () => {
    const platform = readFileSync(path.resolve("docs/platform-support.md"), "utf8");
    expect(readme(), "README missing platform-support link").toContain("docs/platform-support.md");
    for (const text of [
      "PowerShell, cmd, or Git Bash",
      "PATHEXT-aware `.cmd`/`.bat` resolution",
      "cmd is unsupported",
      "portable filenames",
      "core.longpaths true",
      "GIT_VERSION_UNSUPPORTED",
    ]) {
      expect(platform, `platform-support missing ${text}`).toContain(text);
    }
    const hostSetup = readFileSync(path.resolve("docs/host-setup.md"), "utf8");
    expect(hostSetup).toContain("project root as the current working directory");
    expect(hostSetup).toContain("Codex hook execution through cmd.exe is unsupported");
    const configuration = readFileSync(path.resolve("docs/configuration.md"), "utf8");
    expect(configuration).toContain("Matching is case-sensitive even on Windows");
    expect(configuration).toContain("Unicode NFC");
    expect(configuration).toContain("reserved Windows device basenames");
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(troubleshooting).toContain("UNC path");
    expect(troubleshooting).toContain("MAX_PATH");
  });

  test("architecture records the guard latency measurement method and synchronous-design decision", () => {
    const architecture = readFileSync(path.resolve("docs/architecture.md"), "utf8");
    for (const text of [
      "scripts/measure-guard-latency.mjs",
      "static-evaluation",
      "in-process-hook",
      "end-to-end-hook",
      "does not print fixture command lines",
      "async refactor is closed as not needed",
      "accident prevention, not a sandbox",
    ]) {
      expect(architecture, `architecture missing ${text}`).toContain(text);
    }
  });

  test("workflow and troubleshooting docs link the factory conflict-repair workflow", () => {
    const workflow = readFileSync(path.resolve("docs/workflow.md"), "utf8");
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(workflow).toContain("factory-conflict-repair");
    expect(workflow).toContain("semantic-merge review");
    expect(troubleshooting).toContain("factory-conflict-repair");
    expect(troubleshooting).toContain("merge conflict");
    expect(readme()).toContain("factory-conflict-repair <pr>");
  });
});

describe("issue claim precedes worktree creation in documentation", () => {
  const claim = "issue transition <issue> --to factory:in-progress --claim fresh";
  test("first-PR walkthrough claims before creating the worktree", () => {
    const doc = readFileSync(path.resolve("docs/first-pr-walkthrough.md"), "utf8");
    const claimAt = doc.indexOf(claim);
    expect(claimAt).toBeGreaterThan(-1);
    for (const match of doc.matchAll(/worktree create <issue>/g)) {
      expect(match.index).toBeGreaterThan(claimAt);
    }
    expect(doc).toContain("--claim resume");
    expect(doc).toContain("--claim takeover");
  });
  test("manual operator guide, CLI help, and factory-run skill keep the same order", () => {
    const manual = readFileSync(path.resolve("docs/manual-operator.md"), "utf8");
    expect(manual.indexOf("--claim fresh\nsfactory worktree create 123")).toBeGreaterThan(-1);
    const cli = readFileSync(path.resolve("src/cli/commands/worktree.ts"), "utf8");
    expect(cli).toContain("claim the issue before creating its worktree");
    const skill = readFileSync(path.resolve("assets/skills/factory-run/SKILL.md"), "utf8");
    expect(skill.indexOf("### 2. Inspect ownership")).toBeLessThan(
      skill.indexOf("### 3. Create or reuse the isolated worktree"),
    );
  });
});
