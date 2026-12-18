import { describe, expect, test } from "vitest";
import { sanitizeProcessOutput } from "../../src/core/output-safety.js";
import { buildSetupEnvironment, looksSensitiveEnvName } from "../../src/core/process-env.js";
import { runCommand } from "../../src/core/git.js";
import { runManagedProcess } from "../../src/core/setup-process.js";
import { quoteWindowsBatchArgument, quoteWindowsBatchCommand } from "../../src/core/worktree.js";

describe("setup environment filtering", () => {
  test("keeps baseline variables and omits secrets by default", () => {
    const env = buildSetupEnvironment([], {
      PATH: "/usr/bin",
      HOME: "/home/test",
      GITHUB_TOKEN: "secret",
      SSH_AUTH_SOCK: "/tmp/agent",
      HTTP_PROXY: "http://user:pass@proxy",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/test");
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.HTTP_PROXY).toBeUndefined();
  });

  test("passes only explicitly requested additional names", () => {
    const env = buildSetupEnvironment(["NPM_TOKEN"], {
      PATH: "/usr/bin",
      NPM_TOKEN: "secret",
      OTHER_SECRET: "secret",
    });
    expect(env.NPM_TOKEN).toBe("secret");
    expect(env.OTHER_SECRET).toBeUndefined();
  });

  test("passEnv names are exact rather than implicitly case-insensitive", () => {
    const env = buildSetupEnvironment(["npm_token"], {
      NPM_TOKEN: "secret",
      npm_token: "explicit",
    });
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.npm_token).toBe("explicit");
  });

  test("identifies sensitive names for doctor warnings", () => {
    expect(looksSensitiveEnvName("GITHUB_TOKEN")).toBe(true);
    expect(looksSensitiveEnvName("API_KEY")).toBe(true);
    expect(looksSensitiveEnvName("PATH")).toBe(false);
  });
});

describe("process output sanitization", () => {
  test("redacts common token forms and control sequences", () => {
    const output = sanitizeProcessOutput(
      "\u001b[31mfail\u001b[0m token=abc12345678 Bearer abcdef123456789 ghp_abcdefghijklmnopqrstuvwxyz",
    );
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("abc12345678");
    expect(output).not.toContain("abcdef123456789");
    expect(output).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz");
    expect(output).toContain("[redacted]");
  });

  test("truncates large output while preserving the tail", () => {
    const output = sanitizeProcessOutput(`${"x".repeat(5000)}TAIL`, 100);
    expect(output).toContain("[truncated");
    expect(output.endsWith("TAIL")).toBe(true);
    expect(output.length).toBeLessThan(180);
  });
});

describe("Windows batch command quoting", () => {
  test("quotes commands and arguments using cmd.exe-safe batch rules", () => {
    expect(quoteWindowsBatchCommand(String.raw`C:\tools\my tool.cmd`)).toBe(
      String.raw`"C:\tools\my tool.cmd"`,
    );
    expect(quoteWindowsBatchArgument("plain")).toBe('"plain"');
    expect(quoteWindowsBatchArgument("C:\\temp\\")).toBe('"C:\\temp\\\\"');
  });

  test("escapes percent expansion and embedded quotes for cmd.exe", () => {
    expect(quoteWindowsBatchArgument("%CMDCMDLINE:~-1%&calc.exe")).toBe(
      '"%%cd:~,%CMDCMDLINE:~-1%%cd:~,%&calc.exe"',
    );
    expect(quoteWindowsBatchArgument('a\\"b')).toBe('"a\\\\""b"');
  });

  test("rejects line breaks and unsafe executable spellings", () => {
    expect(() => quoteWindowsBatchArgument("line\nbreak")).toThrow(/line breaks/);
    expect(() => quoteWindowsBatchCommand('bad"command.cmd')).toThrow(/unsafe/);
    expect(() => quoteWindowsBatchCommand("trailing.cmd ")).toThrow(/unsafe/);
  });
});

describe("external command failures", () => {
  test("synchronous spawn failures are returned as structured process errors", () => {
    const result = runManagedProcess({
      command: "bad\0command",
      args: [],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 1000,
    });
    expect(result.errorCode).toBe("ERR_INVALID_ARG_VALUE");
    expect(result.error?.message).not.toContain("setup process supervisor exited");
  });

  test("missing executables use a structured factory error code", () => {
    try {
      runCommand("software-factory-definitely-missing-command", [], process.cwd());
      expect.unreachable("missing command should throw");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("EXTERNAL_TOOL_MISSING");
    }
  });
});
