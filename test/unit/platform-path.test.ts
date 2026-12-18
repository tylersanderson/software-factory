import { describe, expect, test } from "vitest";
import { normalizeMsysPath } from "../../src/core/platform-path.js";
import {
  assertWorktreeListPorcelainZOutput,
  isUnsupportedWorktreeListZFailure,
} from "../../src/core/git.js";
import { FactoryError } from "../../src/core/errors.js";

describe("normalizeMsysPath", () => {
  test("converts MSYS drive paths only on win32", () => {
    expect(normalizeMsysPath("/c/Users/example/repo", "win32")).toBe("C:/Users/example/repo");
    expect(normalizeMsysPath("/c", "win32")).toBe("C:/");
    expect(normalizeMsysPath("/D/tools", "win32")).toBe("D:/tools");
    expect(normalizeMsysPath("/c/Users/example/repo", "linux")).toBe("/c/Users/example/repo");
    expect(normalizeMsysPath("/c/Users/example/repo", "darwin")).toBe("/c/Users/example/repo");
  });

  test("leaves non-MSYS path forms untouched", () => {
    for (const value of [
      "/tmp/repo",
      "/cc/not-a-drive",
      "C:\\Users\\example\\repo",
      "C:/Users/example/repo",
      "\\\\server\\share\\repo",
      "relative/repo",
    ]) {
      expect(normalizeMsysPath(value, "win32")).toBe(value);
    }
  });
});

describe("git worktree list -z compatibility diagnostics", () => {
  test("recognizes old-git unknown-option failures", () => {
    expect(
      isUnsupportedWorktreeListZFailure({
        ok: false,
        status: 129,
        stdout: "",
        stderr: "error: unknown option `z'\nusage: git worktree list",
      }),
    ).toBe(true);
  });

  test("does not classify unrelated git failures as old-git failures", () => {
    expect(
      isUnsupportedWorktreeListZFailure({
        ok: false,
        status: 128,
        stdout: "",
        stderr: "fatal: not a git repository",
      }),
    ).toBe(false);
    expect(
      isUnsupportedWorktreeListZFailure({
        ok: false,
        status: 129,
        stdout: "",
        stderr: "error: unknown option `x'",
      }),
    ).toBe(false);
  });

  test("rejects newline-only output because -z was not honored", () => {
    expect(() => assertWorktreeListPorcelainZOutput("worktree /repo\nHEAD abc\n", "/repo")).toThrow(
      FactoryError,
    );
    expect(() => assertWorktreeListPorcelainZOutput("worktree /repo\nHEAD abc\n", "/repo")).toThrow(
      /git 2\.36 or newer/,
    );
    expect(() =>
      assertWorktreeListPorcelainZOutput("worktree /repo\0HEAD abc\0", "/repo"),
    ).not.toThrow();
  });
});
