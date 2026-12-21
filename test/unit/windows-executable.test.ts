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

  test("falls back from a bare command to a .bat candidate on PATH", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".CMD;.BAT" },
      probe(["C:\\tools\\setup.bat"]),
    );
    expect(result).toMatchObject({
      executable: "C:\\tools\\setup.bat",
      kind: "batch",
      extension: ".BAT",
    });
  });

  test("does not resolve bare commands from the working directory", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".CMD;.BAT" },
      probe(["C:\\repo\\setup.bat"]),
    );
    expect(result).toBeUndefined();
  });

  test("does not treat empty PATH entries as the working directory", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: ";C:\\tools;", PATHEXT: ".CMD;.BAT" },
      probe(["C:\\repo\\setup.bat"]),
    );
    expect(result).toBeUndefined();
  });

  test("honors PATHEXT ordering between cmd and bat on PATH", () => {
    const files = ["C:\\tools\\setup.cmd", "C:\\tools\\setup.bat"];
    const cmdFirst = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".CMD;.BAT" },
      probe(files),
    );
    const batFirst = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".BAT;.CMD" },
      probe(files),
    );
    expect(cmdFirst?.executable).toBe("C:\\tools\\setup.cmd");
    expect(batFirst?.executable).toBe("C:\\tools\\setup.bat");
  });

  test("falls back to .EXE when PATHEXT omits it, matching CreateProcess", () => {
    // CreateProcess unconditionally appends .exe for extensionless invocations
    // regardless of PATHEXT; resolution must keep trusted tools like git.exe
    // resolvable even when the operator's PATHEXT lists only batch extensions.
    const result = resolveWindowsExecutable(
      "git",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".BAT;.CMD" },
      probe(["C:\\tools\\git.exe"]),
    );
    expect(result).toMatchObject({ executable: "C:\\tools\\git.exe", kind: "direct" });
  });

  test("operator PATHEXT ordering still wins over the .EXE fallback", () => {
    const result = resolveWindowsExecutable(
      "setup",
      "C:\\repo",
      { PATH: "C:\\tools", PATHEXT: ".BAT;.CMD" },
      probe(["C:\\tools\\setup.bat", "C:\\tools\\setup.exe"]),
    );
    expect(result).toMatchObject({ executable: "C:\\tools\\setup.bat", kind: "batch" });
  });

  test("searches PATH entries", () => {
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

  test("classifies explicit ps1 scripts as unsupported rather than launchable", () => {
    const result = resolveWindowsExecutable(
      ".\\setup.ps1",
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
      { pAtH: "C:\\tools", PaThExT: ".BAT", CoMsPeC: "C:\\Windows\\System32\\cmd.exe" },
      probe(["C:\\tools\\setup.bat"]),
    );
    expect(result?.kind).toBe("batch");
  });
});
