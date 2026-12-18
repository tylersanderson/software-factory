import { describe, expect, test } from "vitest";
import {
  environmentValueCaseInsensitive,
  resolveWindowsExecutable,
} from "../../src/core/windows-executable.js";

function probe(files: string[]) {
  const existing = new Set(files.map((file) => file.replaceAll("/", "\\")));
  return { isFile: (filePath: string) => existing.has(filePath) };
}

describe("resolveWindowsExecutable", () => {
  test("prefers PATHEXT executables over an extensionless POSIX shim", () => {
    const result = resolveWindowsExecutable(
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

  test("does not resolve a bare extensionless command as a fallback candidate", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "", PATHEXT: ".CMD;.BAT" },
      probe(["C:\\repo\\setup"]),
    );
    expect(result).toBeUndefined();
  });

  test("falls back from a bare command to a .bat candidate", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".CMD;.BAT" },
      probe(["C:\\repo\\setup.bat"]),
    );
    expect(result).toMatchObject({
      executable: "C:\\repo\\setup.bat",
      kind: "batch",
      extension: ".BAT",
    });
  });

  test("honors PATHEXT ordering between cmd and bat", () => {
    const files = ["C:\\repo\\setup.cmd", "C:\\repo\\setup.bat"];
    const cmdFirst = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "", PATHEXT: ".CMD;.BAT" },
      probe(files),
    );
    const batFirst = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "", PATHEXT: ".BAT;.CMD" },
      probe(files),
    );
    expect(cmdFirst?.executable).toBe("C:\\repo\\setup.cmd");
    expect(batFirst?.executable).toBe("C:\\repo\\setup.bat");
  });

  test("searches PATH entries after the worktree", () => {
    const result = resolveWindowsExecutable(
      "tool",
      "C:\\repo",
      { PATH: "C:\\one;C:\\two", PATHEXT: ".EXE;.CMD;.BAT" },
      probe(["C:\\two\\tool.exe"]),
    );
    expect(result).toMatchObject({ executable: "C:\\two\\tool.exe", kind: "direct" });
  });

  test("handles explicit relative and explicit bat paths", () => {
    const files = ["C:\\repo\\scripts\\setup.bat"];
    const bareRelative = resolveWindowsExecutable(
      "scripts\\setup",
      "C:\\repo",
      { PATH: "", PATHEXT: ".CMD;.BAT" },
      probe(files),
    );
    const explicitBat = resolveWindowsExecutable(
      "scripts\\setup.bat",
      "C:\\repo",
      { PATH: "", PATHEXT: ".CMD;.BAT" },
      probe(files),
    );
    expect(bareRelative?.executable).toBe("C:\\repo\\scripts\\setup.bat");
    expect(explicitBat?.executable).toBe("C:\\repo\\scripts\\setup.bat");
  });

  test("classifies ps1 scripts as unsupported rather than launchable", () => {
    const result = resolveWindowsExecutable(
      "setup.ps1",
      "C:\\repo",
      { PATH: "", PATHEXT: ".PS1;.CMD" },
      probe(["C:\\repo\\setup.ps1"]),
    );
    expect(result?.kind).toBe("unsupported");
  });

  test("finds PATH PATHEXT and COMSPEC case-insensitively", () => {
    expect(environmentValueCaseInsensitive({ pAtH: "x" }, "PATH")).toBe("x");
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { pAtH: "", PaThExT: ".BAT", CoMsPeC: "C:\\Windows\\System32\\cmd.exe" },
      probe(["C:\\repo\\setup.bat"]),
    );
    expect(result?.kind).toBe("batch");
  });
});
