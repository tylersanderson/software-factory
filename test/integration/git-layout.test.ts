import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, test } from "vitest";
import { getPrimaryCheckoutRoot } from "../../src/core/git.js";
import { cleanupTempDirs, createGitRepo, git, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("git checkout layouts", () => {
  test("resolves the primary checkout from a linked worktree", () => {
    const repo = createGitRepo();
    git(repo, ["branch", "feature"]);
    const linked = path.join(path.dirname(repo), "linked-checkout");
    git(repo, ["worktree", "add", "-q", linked, "feature"]);
    mkdirSync(path.join(linked, "nested"), { recursive: true });
    expect(getPrimaryCheckoutRoot(path.join(linked, "nested"))).toBe(realpathSync.native(repo));
  });

  test("resolves a submodule checkout as its own primary checkout", () => {
    const sub = createGitRepo("submodule-source");
    const superRepo = createGitRepo("super");
    git(superRepo, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      sub,
      "modules/sub",
    ]);
    git(superRepo, ["commit", "-qm", "add submodule"]);
    const nested = path.join(superRepo, "modules", "sub");
    expect(getPrimaryCheckoutRoot(nested)).toBe(realpathSync.native(nested));
  });

  test("resolves a separate-git-dir checkout", () => {
    const parent = makeTempDir();
    const worktree = path.join(parent, "separate-worktree");
    const gitDir = path.join(parent, "separate.git");
    execFileSync("git", ["init", "-q", "-b", "main", "--separate-git-dir", gitDir, worktree]);
    git(worktree, ["config", "user.email", "factory@example.com"]);
    git(worktree, ["config", "user.name", "Factory Test"]);
    writeFileSync(path.join(worktree, "README.md"), "# separate\n");
    git(worktree, ["add", "README.md"]);
    git(worktree, ["commit", "-qm", "initial"]);
    expect(getPrimaryCheckoutRoot(worktree)).toBe(realpathSync.native(worktree));
  });

  test("resolves a submodule primary checkout from its linked worktree", () => {
    const sub = createGitRepo("submodule-source");
    const superRepo = createGitRepo("super");
    git(superRepo, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      sub,
      "modules/sub",
    ]);
    git(superRepo, ["commit", "-qm", "add submodule"]);
    const subRoot = path.join(superRepo, "modules", "sub");
    git(subRoot, ["branch", "feature"]);
    const linked = path.join(path.dirname(superRepo), "linked-submodule");
    git(subRoot, ["worktree", "add", "-q", linked, "feature"]);
    expect(getPrimaryCheckoutRoot(linked)).toBe(realpathSync.native(subRoot));
  });
});
