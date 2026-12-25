import { statSync } from "node:fs";
import path from "node:path";
import { FactoryError } from "./errors.js";

export type WindowsExecutableKind = "direct" | "batch" | "unsupported";

export interface WindowsExecutableResolution {
  executable: string;
  kind: WindowsExecutableKind;
  extension: string;
}

export interface WindowsExecutableProbe {
  isFile?: (filePath: string) => boolean;
}

const DEFAULT_PATHEXT = [".EXE", ".CMD", ".BAT"];

function assertNoWindowsLineBreaks(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `${field} cannot contain line breaks when invoked through cmd.exe`,
    );
  }
}

function escapeWindowsPercent(value: string): string {
  return value.replace(/%/g, "%%cd:~,%");
}

export function quoteWindowsBatchCommand(value: string): string {
  assertNoWindowsLineBreaks(value, "structured executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `structured executable is unsafe to invoke through cmd.exe: ${value}`,
    );
  }
  return `"${escapeWindowsPercent(value)}"`;
}

export function quoteWindowsBatchArgument(value: string): string {
  assertNoWindowsLineBreaks(value, "structured argument");
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes++;
      continue;
    }
    if (char === '"') {
      quoted += "\\".repeat(backslashes * 2) + '""';
    } else {
      quoted += "\\".repeat(backslashes) + char;
    }
    backslashes = 0;
  }
  return escapeWindowsPercent(`${quoted}${"\\".repeat(backslashes * 2)}"`);
}

function defaultIsFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function environmentValueCaseInsensitive(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function pathExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = environmentValueCaseInsensitive(env, "PATHEXT");
  if (!raw) return DEFAULT_PATHEXT;
  const parsed = raw
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry.startsWith(".") ? entry : `.${entry}`).toUpperCase());
  return parsed.length > 0 ? [...new Set(parsed)] : DEFAULT_PATHEXT;
}

function hasPathSeparator(executable: string): boolean {
  return (
    executable.includes("/") ||
    executable.includes("\\") ||
    /^[A-Za-z]:/.test(executable) ||
    executable.startsWith("\\\\")
  );
}

function extensionOf(executable: string): string {
  const basename = executable.split(/[\\/]/).pop() ?? executable;
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? basename.slice(dot).toUpperCase() : "";
}

function kindForExtension(extension: string): WindowsExecutableKind {
  if (extension === ".CMD" || extension === ".BAT") return "batch";
  if (extension === ".PS1") return "unsupported";
  return "direct";
}

function resolutionFor(executable: string): WindowsExecutableResolution {
  const extension = extensionOf(executable);
  return {
    executable: path.win32.normalize(executable),
    kind: kindForExtension(extension),
    extension,
  };
}

export function resolveWindowsExecutable(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  probe: WindowsExecutableProbe = {},
): WindowsExecutableResolution | undefined {
  const isFile = probe.isFile ?? defaultIsFile;
  // CreateProcess unconditionally tries `<name>.exe` for extensionless
  // invocations regardless of PATHEXT — PATHEXT ordering is a cmd.exe shell
  // concept layered on top. Always probe .EXE as a fallback so trusted tools
  // like git.exe remain resolvable even under an unusual operator PATHEXT,
  // while honoring the operator's ordering for every extension it does list.
  const extensions = pathExtensions(env);
  if (!extensions.includes(".EXE")) extensions.push(".EXE");
  const explicitPath = hasPathSeparator(executable);
  const extension = extensionOf(executable);

  const candidateBases: string[] = [];
  if (explicitPath) {
    candidateBases.push(path.win32.resolve(cwd, executable));
  } else {
    const pathValue = environmentValueCaseInsensitive(env, "PATH") ?? "";
    for (const entry of pathValue.split(";")) {
      // Empty PATH entries mean the process current directory to Windows
      // CreateProcess resolution. Factory-controlled execution must never
      // resolve a bare command through a potentially untrusted worktree, so
      // they are ignored here; repository-local tools must be invoked through
      // an explicit relative path instead.
      if (!entry.trim()) continue;
      candidateBases.push(path.win32.join(entry, executable));
    }
  }

  for (const base of candidateBases) {
    if (extension) {
      if (isFile(base)) return resolutionFor(base);
      continue;
    }
    for (const candidateExtension of extensions) {
      const candidate = `${base}${candidateExtension.toLowerCase()}`;
      if (isFile(candidate)) return resolutionFor(candidate);
    }
    if (explicitPath && isFile(base)) return resolutionFor(base);
  }
  return undefined;
}
