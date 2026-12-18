import { describe, expect, test } from "vitest";
import {
  evaluateWindowsFilesystemCompatibility,
  WINDOWS_LONG_PATH_WARNING_THRESHOLD,
} from "../../src/core/platform-compatibility.js";

function checkNamed(
  checks: ReturnType<typeof evaluateWindowsFilesystemCompatibility>,
  name: string,
) {
  const found = checks.find((check) => check.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

describe("Windows filesystem compatibility diagnostics", () => {
  test("produces no diagnostics on non-Windows platforms", () => {
    expect(
      evaluateWindowsFilesystemCompatibility({
        platform: "linux",
        checkoutPath: "/repo",
        gitLongPaths: null,
      }),
    ).toEqual([]);
  });

  test("warns for UNC checkouts because cmd setup executables are unreliable there", () => {
    for (const checkoutPath of [
      "\\\\server\\share\\repo",
      "//server/share/repo",
      "\\\\?\\UNC\\server\\share\\repo",
    ]) {
      const checks = evaluateWindowsFilesystemCompatibility({
        platform: "win32",
        checkoutPath,
        gitLongPaths: true,
      });
      const unc = checkNamed(checks, "windows UNC path");
      expect(unc.ok, checkoutPath).toBe(false);
      expect(unc.detail).toContain("cmd.exe-based setup commands");
      expect(unc.detail).toContain("mapped drive");
    }
  });

  test("accepts local drive checkouts", () => {
    const checks = evaluateWindowsFilesystemCompatibility({
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      gitLongPaths: true,
    });
    expect(checkNamed(checks, "windows UNC path").ok).toBe(true);
  });

  test("warns when representative paths approach legacy MAX_PATH", () => {
    const longPath = `C:\\${"very-long-directory-name\\".repeat(12)}repo`;
    expect(longPath.length).toBeGreaterThanOrEqual(WINDOWS_LONG_PATH_WARNING_THRESHOLD);
    const checks = evaluateWindowsFilesystemCompatibility({
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: longPath,
      gitLongPaths: true,
    });
    const longPaths = checkNamed(checks, "windows long paths");
    expect(longPaths.ok).toBe(false);
    expect(longPaths.detail).toContain("MAX_PATH");
  });

  test("warns when git long paths are disabled or unset even for shorter checkouts", () => {
    for (const gitLongPaths of [false, null]) {
      const checks = evaluateWindowsFilesystemCompatibility({
        platform: "win32",
        checkoutPath: "C:\\src\\repo",
        gitLongPaths,
      });
      const longPaths = checkNamed(checks, "windows long paths");
      expect(longPaths.ok).toBe(false);
      expect(longPaths.detail).toContain("core.longpaths");
    }
  });

  test("accepts short representative paths when git long paths are enabled", () => {
    const checks = evaluateWindowsFilesystemCompatibility({
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: "C:\\src\\repo-wt-1",
      gitLongPaths: true,
    });
    expect(checkNamed(checks, "windows long paths").ok).toBe(true);
  });
});
