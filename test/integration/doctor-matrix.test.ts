import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runDoctor } from "../../src/cli/doctor.js";
import { writeOperationJournal } from "../../src/sync/journal.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import { installManagedProject } from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

function check(report: ReturnType<typeof runDoctor>, name: string) {
  const found = report.checks.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

describe("doctor readiness matrix", () => {
  test("malformed config fails config validation and managed-file evaluation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".factory/config.json"), "{corrupt\n");

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    expect(check(report, "config valid").ok).toBe(false);
    expect(check(report, "config valid").detail).toContain("Failed to parse");
    expect(check(report, "managed files").ok).toBe(false);
  });

  test("empty verifyCommand is a required readiness failure", () => {
    const repo = createGitRepo();
    installManagedProject(repo, { verifyCommand: "" });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const verify = check(report, "verify command");
    expect(verify.ok).toBe(false);
    expect(verify.required).toBe(true);
  });

  test("missing generated runtime/context is reported as managed drift", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    rmSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"), { force: true });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const managed = check(report, "managed files");
    expect(managed.ok).toBe(false);
    expect(managed.detail).toContain("stale or missing");
  });

  test("user-modified managed content is reported as a managed-file conflict", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeFileSync(path.join(repo, ".factory/context.md"), "user edit\n");

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    expect(check(report, "managed files").detail).toContain("modified after installation");
  });

  test("an interrupted operation journal is surfaced as an optional recovery warning", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeOperationJournal(repo, "sync", ["create .factory/context.md"]);

    const report = runDoctor(repo);
    const journal = check(report, "operation journal");
    expect(journal.ok).toBe(false);
    expect(journal.required).toBe(false);
    expect(journal.detail).toContain("interrupted sync");
    expect(report.ok).toBe(true);
  });

  test("missing configured host hook files are required failures", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      schemaVersion: 3,
      agents: { targets: ["claude"], hooks: true, skills: false, instructions: false },
    });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const hook = check(report, "agent hooks: claude");
    expect(hook.ok).toBe(false);
    expect(hook.required).toBe(true);
  });

  test("PR trust policy warnings distinguish empty trusted authors and unsafe any-author", () => {
    const emptyTrusted = createGitRepo("repo-empty-trust");
    installManagedProject(emptyTrusted, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const emptyReport = runDoctor(emptyTrusted);
    expect(check(emptyReport, "PR triage readiness").ok).toBe(false);
    expect(check(emptyReport, "PR triage readiness").detail).toContain("trustedPrAuthors is empty");

    const anyAuthor = createGitRepo("repo-any-author");
    installManagedProject(anyAuthor, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prCheckout: "any-author",
        prSetup: "trusted-authors",
        trustedPrAuthors: [],
      },
    });
    const anyReport = runDoctor(anyAuthor);
    expect(check(anyReport, "PR checkout trust").ok).toBe(false);
    expect(check(anyReport, "PR setup trust").ok).toBe(false);
  });
});
