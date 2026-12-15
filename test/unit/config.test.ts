import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { DEFAULT_CONFIG, loadConfig, validateConfig } from "../../src/core/config.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-config-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("config validation", () => {
  test("applies safe defaults", () => {
    const config = validateConfig({ schemaVersion: 2 });
    expect(config.baseBranch).toBe("main");
    expect(config.worktree.prCheckout).toBe("trusted-authors");
    expect(config.worktree.prSetup).toBe("never");
    expect(config.maxRepairCycles).toBe(3);
  });

  test("rejects unsupported schema versions", () => {
    expect(() => validateConfig({ schemaVersion: 1 })).toThrow(/schemaVersion/);
    expect(() => validateConfig({ schemaVersion: 3 })).toThrow(/schemaVersion/);
  });

  test("validates nested arrays and setup commands", () => {
    const config = validateConfig({
      schemaVersion: 2,
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local" }],
        setupCommands: [
          {
            executable: "npm",
            args: ["ci"],
            ifFileExists: "package-lock.json",
            ifMissing: "node_modules",
          },
        ],
      },
    });
    expect(config.worktree.copyFiles[0]?.ifMissing).toBe(true);
    expect(config.worktree.setupCommands[0]?.executable).toBe("npm");
    expect(config.worktree.setupCommands[0]?.args).toEqual(["ci"]);
  });

  test("rejects invalid trust policy", () => {
    expect(() => validateConfig({ schemaVersion: 2, worktree: { prSetup: "sometimes" } })).toThrow(
      /prSetup/,
    );
  });

  test("rejects nested config sections with scalar types", () => {
    expect(() => validateConfig({ schemaVersion: 2, worktree: "bad" })).toThrow(
      /worktree must be an object/,
    );
    expect(() => validateConfig({ schemaVersion: 2, review: "bad" })).toThrow(
      /review must be an object/,
    );
  });

  test("rejects absolute and escaping paths in file-oriented configuration", () => {
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { copyFiles: [{ from: "../secret", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { copyFiles: [{ from: ".env.example", to: "/tmp/out" }] },
      }),
    ).toThrow(/relative path/);
    expect(() => validateConfig({ schemaVersion: 2, projectDocs: ["../outside.md"] })).toThrow(
      /relative path/,
    );
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { copyFiles: [{ from: "C:foo", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { copyFiles: [{ from: "C:/foo", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
  });

  test("rejects empty setup commands and non-file copy paths", () => {
    expect(() =>
      validateConfig({ schemaVersion: 2, worktree: { setupCommands: [{ executable: "  " }] } }),
    ).toThrow(/must not be empty/);
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { setupCommands: [{ shellCommand: "npm ci", args: ["--x"] }] },
      }),
    ).toThrow(/args is not allowed/);
    expect(() =>
      validateConfig({ schemaVersion: 2, worktree: { copyFiles: [{ from: ".", to: ".env" }] } }),
    ).toThrow(/file path/);
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { copyFiles: [{ from: ".env.example", to: "dir/" }] },
      }),
    ).toThrow(/file path/);
  });

  test("loads config from .factory/config.json and defaults when absent", () => {
    const dir = tempDir();
    expect(loadConfig(dir)).toEqual(DEFAULT_CONFIG);
    mkdirSync(path.join(dir, ".factory"), { recursive: true });
    writeFileSync(
      path.join(dir, ".factory", "config.json"),
      JSON.stringify({ schemaVersion: 2, baseBranch: "trunk" }),
    );
    expect(loadConfig(dir).baseBranch).toBe("trunk");
  });

  test("emits migration-oriented errors for schema v1 and removed command strings", () => {
    expect(() => validateConfig({ schemaVersion: 1 })).toThrow(/migrate/);
    expect(() =>
      validateConfig({ schemaVersion: 2, worktree: { setupCommands: [{ command: "npm ci" }] } }),
    ).toThrow(/removed in schemaVersion 2/);
  });

  test("rejects invalid setup timeout and passEnv values", () => {
    for (const timeoutSeconds of [0, -1, 1.5, 3601]) {
      expect(() =>
        validateConfig({
          schemaVersion: 2,
          worktree: { setupCommands: [{ executable: "npm", timeoutSeconds }] },
        }),
      ).toThrow(/timeoutSeconds/);
    }
    expect(() =>
      validateConfig({
        schemaVersion: 2,
        worktree: { setupCommands: [{ executable: "npm", passEnv: ["BAD-NAME"] }] },
      }),
    ).toThrow(/environment variable name/);
  });

  test("rejects UNC-like, NUL-containing, and backslash escaping paths", () => {
    for (const from of ["\\\\server\\share", "C:\\foo", "safe\\..\\outside", "bad\0path"]) {
      expect(
        () =>
          validateConfig({
            schemaVersion: 2,
            worktree: { copyFiles: [{ from, to: ".env.local" }] },
          }),
        from,
      ).toThrow(/relative path/);
    }
  });
});
