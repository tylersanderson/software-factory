import { describe, expect, test } from "vitest";
import {
  quoteWindowsBatchArgument,
  quoteWindowsBatchCommand,
} from "../../src/core/structured-command.js";
import {
  quoteScriptWindowsBatchArgument,
  quoteScriptWindowsBatchCommand,
  resolveScriptWindowsExecutable,
  windowsBatchCommandLine,
} from "../../scripts/windows-process-utils.mjs";

function probe(files: string[]) {
  const existing = new Set(files.map((file) => file.replaceAll("/", "\\")));
  return { isFile: (filePath: string) => existing.has(filePath) };
}

describe("script Windows executable resolution", () => {
  test("resolves npm through PATHEXT rather than an extensionless POSIX shim", () => {
    const result = resolveScriptWindowsExecutable(
      "npm",
      "C:\\repo",
      { PATH: "C:\\Program Files\\nodejs", PATHEXT: ".EXE;.CMD;.BAT" },
      probe(["C:\\Program Files\\nodejs\\npm", "C:\\Program Files\\nodejs\\npm.cmd"]),
    );
    expect(result).toMatchObject({
      executable: "C:\\Program Files\\nodejs\\npm.cmd",
      kind: "batch",
      extension: ".CMD",
    });
  });

  test("honors PATHEXT ordering and finds bat shims", () => {
    const files = ["C:\\tools\\tool.cmd", "C:\\tools\\tool.bat"];
    const cmdFirst = resolveScriptWindowsExecutable(
      "tool",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".CMD;.BAT" },
      probe(files),
    );
    const batFirst = resolveScriptWindowsExecutable(
      "tool",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".BAT;.CMD" },
      probe(files),
    );
    expect(cmdFirst?.executable).toBe("C:\\tools\\tool.cmd");
    expect(batFirst?.executable).toBe("C:\\tools\\tool.bat");
  });

  test("uses case-insensitive PATH and COMSPEC-adjacent environment keys", () => {
    const result = resolveScriptWindowsExecutable(
      "npm",
      "C:\\repo",
      { pAtH: "C:\\nodejs", PaThExT: ".cmd" },
      probe(["C:\\nodejs\\npm.cmd"]),
    );
    expect(result?.kind).toBe("batch");
  });

  test("classifies ps1 as unsupported", () => {
    const result = resolveScriptWindowsExecutable(
      "tool.ps1",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".PS1;.CMD" },
      probe(["C:\\tools\\tool.ps1"]),
    );
    expect(result?.kind).toBe("unsupported");
  });
});

describe("script and production Windows batch quoting parity", () => {
  test("matches production executable quoting", () => {
    for (const value of [
      "C:\\Program Files\\nodejs\\npm.cmd",
      "C:\\repo with spaces\\tool.cmd",
      "C:\\tools\\100%complete.cmd",
      "C:\\tools\\caret^and&ampersand.cmd",
    ]) {
      expect(quoteScriptWindowsBatchCommand(value)).toBe(quoteWindowsBatchCommand(value));
    }
  });

  test("matches production argument quoting including percent quotes and backslashes", () => {
    for (const value of [
      "plain",
      "with spaces",
      "100%percent",
      "caret^and&ampersand",
      'embedded "quote"',
      "trailing\\",
      'quote before backslash\\"',
      "",
    ]) {
      expect(quoteScriptWindowsBatchArgument(value)).toBe(quoteWindowsBatchArgument(value));
    }
  });

  test("renders the cmd /c command line using production-compatible quoting", () => {
    expect(
      windowsBatchCommandLine("C:\\Program Files\\nodejs\\npm.cmd", [
        "install",
        "--ignore-scripts",
        "C:\\tmp with spaces\\package.tgz",
      ]),
    ).toBe(
      '"C:\\Program Files\\nodejs\\npm.cmd" "install" "--ignore-scripts" "C:\\tmp with spaces\\package.tgz"',
    );
  });

  test("rejects line breaks in executable and arguments", () => {
    expect(() => quoteScriptWindowsBatchCommand("C:\\tools\\x.cmd\n")).toThrow(/line breaks/);
    expect(() => quoteScriptWindowsBatchArgument("x\ny")).toThrow(/line breaks/);
  });
});
