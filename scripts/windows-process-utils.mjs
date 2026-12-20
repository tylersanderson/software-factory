import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";

const DEFAULT_PATHEXT = [".EXE", ".CMD", ".BAT"];

function environmentValueCaseInsensitive(env, name) {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function pathExtensions(env) {
  const raw = environmentValueCaseInsensitive(env, "PATHEXT");
  if (!raw) return DEFAULT_PATHEXT;
  const parsed = raw
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry.startsWith(".") ? entry : `.${entry}`).toUpperCase());
  return parsed.length > 0 ? [...new Set(parsed)] : DEFAULT_PATHEXT;
}

function defaultIsFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function hasPathSeparator(executable) {
  return (
    executable.includes("/") ||
    executable.includes("\\") ||
    /^[A-Za-z]:/.test(executable) ||
    executable.startsWith("\\\\")
  );
}

function extensionOf(executable) {
  const basename = executable.split(/[\\/]/).pop() ?? executable;
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? basename.slice(dot).toUpperCase() : "";
}

function kindForExtension(extension) {
  if (extension === ".CMD" || extension === ".BAT") return "batch";
  if (extension === ".PS1") return "unsupported";
  return "direct";
}

function resolutionFor(executable) {
  const extension = extensionOf(executable);
  return {
    executable: path.win32.normalize(executable),
    kind: kindForExtension(extension),
    extension,
  };
}

export function resolveScriptWindowsExecutable(executable, cwd, env = process.env, probe = {}) {
  const isFile = probe.isFile ?? defaultIsFile;
  // CreateProcess unconditionally tries `<name>.exe` for extensionless
  // invocations regardless of PATHEXT; probe .EXE as a fallback so trusted
  // tools stay resolvable under an unusual operator PATHEXT while still
  // honoring the operator's ordering for the extensions it lists.
  const extensions = pathExtensions(env);
  if (!extensions.includes(".EXE")) extensions.push(".EXE");
  const explicitPath = hasPathSeparator(executable);
  const extension = extensionOf(executable);
  const candidateBases = [];
  if (explicitPath) {
    candidateBases.push(path.win32.resolve(cwd, executable));
  } else {
    const pathValue = environmentValueCaseInsensitive(env, "PATH") ?? "";
    for (const entry of pathValue.split(";")) {
      // Empty PATH entries denote the process current directory in Windows
      // resolution. Never use the caller-controlled cwd for bare command
      // names; explicit relative paths remain supported above.
      if (!entry.trim()) continue;
      candidateBases.push(path.win32.join(entry, executable));
    }
  }

  for (const base of candidateBases) {
    if (extension) {
      if (isFile(base)) return resolutionFor(base);
      continue;
    }
    // CreateProcess does not usefully execute the extensionless POSIX shell
    // scripts that often accompany npm-installed .cmd shims. Prefer real
    // PATHEXT executables, then retain extensionless explicit paths as a
    // deliberate last-resort direct executable case.
    for (const candidateExtension of extensions) {
      const candidate = `${base}${candidateExtension.toLowerCase()}`;
      if (isFile(candidate)) return resolutionFor(candidate);
    }
    if (explicitPath && isFile(base)) return resolutionFor(base);
  }
  return undefined;
}

function assertNoWindowsLineBreaks(value, field) {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${field} cannot contain line breaks when invoked through cmd.exe`);
  }
}

function escapeWindowsPercent(value) {
  return value.replace(/%/g, "%%cd:~,%");
}

export function quoteScriptWindowsBatchCommand(value) {
  assertNoWindowsLineBreaks(value, "setup executable");
  if (value.includes('"') || /[.\s]+$/.test(value)) {
    throw new Error(`setup executable is unsafe to invoke through cmd.exe: ${value}`);
  }
  return `"${escapeWindowsPercent(value)}"`;
}

export function quoteScriptWindowsBatchArgument(value) {
  assertNoWindowsLineBreaks(value, "setup argument");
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

export function windowsBatchCommandLine(executable, args) {
  return [
    quoteScriptWindowsBatchCommand(path.win32.normalize(executable)),
    ...args.map(quoteScriptWindowsBatchArgument),
  ].join(" ");
}

function execOptions(options) {
  return {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  };
}

function runWindowsBatch(executable, args, options) {
  const env = options.env ?? process.env;
  const comspec = environmentValueCaseInsensitive(env, "COMSPEC") ?? "cmd.exe";
  const commandLine = windowsBatchCommandLine(executable, args);
  return execFileSync(comspec, ["/d", "/e:on", "/v:off", "/s", "/c", `"${commandLine}"`], {
    ...execOptions(options),
    windowsVerbatimArguments: true,
  });
}

export function runCrossPlatformProcess(command, args, options = {}) {
  if (process.platform !== "win32") {
    return execFileSync(command, args, execOptions(options));
  }
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const resolution = resolveScriptWindowsExecutable(command, cwd, env);
  if (!resolution) {
    throw new Error(
      `${command} could not be resolved as a Windows executable using PATHEXT${hasPathSeparator(command) ? ` in ${cwd}` : " on PATH"}`,
    );
  }
  if (resolution.kind === "unsupported") {
    throw new Error(
      `${resolution.extension} scripts are not launched implicitly on Windows; invoke the intended interpreter explicitly`,
    );
  }
  if (resolution.kind === "batch") return runWindowsBatch(resolution.executable, args, options);
  return execFileSync(resolution.executable, args, execOptions(options));
}

export function runNpmProcess(args, options = {}) {
  return runCrossPlatformProcess("npm", args, options);
}
