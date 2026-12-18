import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryErrorCode } from "../../src/core/errors.js";
import { listWorktrees } from "../../src/core/git.js";
import { cleanupTempDirs, createGitRepo, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("minimum git diagnostics", () => {
  test.runIf(process.platform !== "win32")(
    "reports git 2.36 requirement when a fake older git rejects -z",
    () => {
      const repo = createGitRepo();
      const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
      const bin = path.join(makeTempDir("software-factory-old-git-"), "bin");
      mkdirSync(bin, { recursive: true });
      const fakeGit = path.join(bin, "git");
      writeFileSync(
        fakeGit,
        `#!/bin/sh
if [ "$1" = "worktree" ] && [ "$2" = "list" ]; then
  echo "error: unknown option 'z'" >&2
  echo "usage: git worktree list" >&2
  exit 129
fi
exec ${JSON.stringify(realGit)} "$@"
`,
      );
      chmodSync(fakeGit, 0o755);
      const oldPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ""}`;
      try {
        let thrown: unknown;
        try {
          listWorktrees(repo);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(factoryErrorCode(thrown)).toBe("GIT_VERSION_UNSUPPORTED");
        expect((thrown as Error).message).toContain("git 2.36 or newer");
      } finally {
        process.env.PATH = oldPath;
      }
    },
  );
});
