import { describe, expect, test } from "vitest";
import { sanitizeProcessOutput } from "../../src/core/output-safety.js";
import { buildSetupEnvironment, looksSensitiveEnvName } from "../../src/core/process-env.js";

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
