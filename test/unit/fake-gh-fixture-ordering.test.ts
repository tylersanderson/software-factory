import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, createGitRepo, git, installFakeGh } from "../helpers/git-fixture.js";
import { installReadinessFixture } from "../helpers/pr-merge-readiness-repo.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { prReviewEvidenceDirectory } from "../../src/core/pr-review-evidence.js";

afterEach(cleanupTempDirs);

describe("fake gh fixture ordering", () => {
  it("installFakeGh moves HEAD, so head-bound artifacts must be written afterwards", () => {
    const repo = createGitRepo();
    const before = git(repo, ["rev-parse", "HEAD"]).trim();
    const restore = installFakeGh(repo, { api: "process.exit(0);" });
    try {
      expect(git(repo, ["rev-parse", "HEAD"]).trim()).not.toBe(before);
    } finally {
      restore();
    }
  });

  it("installReadinessFixture binds review evidence to the post-install HEAD", () => {
    const repo = createGitRepo();
    const restore = installReadinessFixture(repo, { actions: "success" });
    try {
      const head = git(repo, ["rev-parse", "HEAD"]).trim();
      const dir = prReviewEvidenceDirectory(repo);
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      expect(JSON.parse(readFileSync(path.join(dir, files[0]!), "utf8")).headOid).toBe(head);
    } finally {
      restore();
    }
  });
});
