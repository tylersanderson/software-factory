import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { expectCliSuccess, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import { linkLocalSfactoryPackage } from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

function writeLinkedConfig(repo: string): void {
  writeFactoryConfig(repo, {
    installMode: "linked",
    $schema: "../node_modules/sfactory/assets/schema/factory-config.schema.json",
    agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
  });
}

describe("post-sync hook verification", () => {
  test("linked sync passes when the sfactory package is installed", () => {
    const repo = createGitRepo();
    writeLinkedConfig(repo);
    linkLocalSfactoryPackage(repo);
    const result = runCli(["sync"], repo);
    expectCliSuccess(result);
    expect(existsSync(path.join(repo, ".factory", "hook.mjs"))).toBe(true);
  });

  test("linked sync fails with actionable guidance when the package is missing", () => {
    const repo = createGitRepo();
    writeLinkedConfig(repo);
    // No node_modules/sfactory: the shim cannot load the hook implementation.
    const result = runCli(["sync"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("post-sync hook verification failed");
    expect(result.stderr).toContain("for linked installs, run npm install");
    // The sync itself still completed its writes; only verification failed.
    expect(existsSync(path.join(repo, ".factory", "hook.mjs"))).toBe(true);
  });

  test("vendored sync probes pass without any node_modules", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    const result = runCli(["sync"], repo);
    expectCliSuccess(result);
    expect(existsSync(path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"))).toBe(true);
  });

  test("sync --check does not run probes in a linked repo without the package", () => {
    const repo = createGitRepo();
    writeLinkedConfig(repo);
    const result = runCli(["sync", "--check"], repo);
    // Drift-driven output only: no post-sync verification noise on a check.
    expect(result.stderr).not.toContain("post-sync hook verification failed");
  });

  test("sync with hooks disabled never probes", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: false, skills: true, instructions: true },
    });
    const result = runCli(["sync"], repo);
    expectCliSuccess(result);
  });
});
