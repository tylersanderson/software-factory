import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";
import { runVerificationCommand } from "../../src/core/verification.js";

function validateConfig(input: Record<string, unknown>): ReturnType<typeof validateConfigRaw> {
  return validateConfigRaw({ schemaVersion: 1, ...input });
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-verification-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("canonical verification execution configuration", () => {
  test("host verification passes only explicit verify.passEnv names", () => {
    const dir = tempDir();
    const script = path.join(dir, "capture-env.cjs");
    writeFileSync(
      script,
      'console.log(JSON.stringify({ safe: process.env.SAFE_VALUE === "yes", secret: Boolean(process.env.SECRET_TOKEN) }));\n',
    );
    process.env.SAFE_VALUE = "yes";
    process.env.SECRET_TOKEN = "verification-secret";
    try {
      const execution = runVerificationCommand(
        validateConfig({ verifyCommand: "unused", verify: { passEnv: ["SAFE_VALUE"] } }),
        dir,
        `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`,
        "host",
      );
      expect(execution.passed).toBe(true);
      expect(JSON.parse(execution.stdoutTail)).toEqual({ safe: true, secret: false });
    } finally {
      delete process.env.SAFE_VALUE;
      delete process.env.SECRET_TOKEN;
    }
  });

  test("host verification uses verify.timeoutSeconds rather than setup or isolation defaults", () => {
    const dir = tempDir();
    const script = path.join(dir, "sleep.cjs");
    writeFileSync(script, "setTimeout(() => {}, 5000);\n");
    const execution = runVerificationCommand(
      validateConfig({ verifyCommand: "unused", verify: { timeoutSeconds: 1 } }),
      dir,
      `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`,
      "host",
    );
    expect(execution.timedOut).toBe(true);
    expect(execution.passed).toBe(false);
  });
});
