import { afterEach, describe, expect, test } from "vitest";
import { expectCliJsonFailure, expectCliSuccess, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import { writeReadinessConfig } from "../helpers/pr-merge-readiness-repo.js";

afterEach(() => cleanupTempDirs());

describe("pr merge-readiness command surface", () => {
  test("uses the versioned JSON error envelope for fatal errors in JSON mode", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    expectCliJsonFailure(runCli(["pr", "merge-readiness", "0", "--json"], repo), "INVALID_INPUT");
  });

  test("help states that readiness is not a merge instruction", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["help", "pr"], repo);
    expectCliSuccess(result);
    expect(result.stdout).toContain("merge-readiness");
    expect(result.stdout).toContain("not a merge instruction");
  });
});
