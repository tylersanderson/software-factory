import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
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
    expect(() => validateConfig({ schemaVersion: 4 })).toThrow(/schemaVersion/);
  });

  test("accepts schema v3 agent, provider, layout, and port configuration", () => {
    const config = validateConfig({
      schemaVersion: 3,
      agents: { targets: ["claude", "manual"], hooks: true, skills: true, instructions: false },
      provider: { type: "github", remote: "upstream", fetch: false },
      layout: {
        worktreeParent: "../factory-worktrees",
        issueName: "issue-{number}-{repo}",
        prName: "pr-{number}-{repo}",
      },
      ports: { primary: 4100, issueBase: 4101, prBase: 4301, modulo: 80 },
    });
    expect(config.schemaVersion).toBe(3);
    expect(config.agents.targets).toEqual(["claude", "manual"]);
    expect(config.provider.remote).toBe("upstream");
    expect(config.provider.fetch).toBe(false);
    expect(config.layout.issueName).toBe("issue-{number}-{repo}");
    expect(config.ports.modulo).toBe(80);
  });

  test("normalizes schema v2 as legacy input with schema v3 defaults", () => {
    const config = validateConfig({ schemaVersion: 2 });
    expect(config.schemaVersion).toBe(3);
    expect(config.agents.targets).toEqual(["devin"]);
    expect(config.provider).toEqual({ type: "github", remote: "origin", fetch: true });
    expect(config.layout.worktreeParent).toBe("..");
    expect(config.ports.issueBase).toBe(3101);
  });

  test("rejects invalid schema v3 topology and agent values", () => {
    expect(() => validateConfig({ schemaVersion: 3, agents: { targets: ["unknown"] } })).toThrow(
      /agents\.targets/,
    );
    expect(() =>
      validateConfig({ schemaVersion: 3, agents: { targets: ["claude", "claude"] } }),
    ).toThrow(/duplicate/);
    expect(() => validateConfig({ schemaVersion: 3, provider: { type: "gitlab" } })).toThrow(
      /provider\.type/,
    );
    expect(() =>
      validateConfig({ schemaVersion: 3, layout: { issueName: "missing-number" } }),
    ).toThrow(/\{number\}/);
    expect(() => validateConfig({ schemaVersion: 3, layout: { worktreeParent: "." } })).toThrow(
      /outside the primary checkout/,
    );
    expect(() =>
      validateConfig({
        schemaVersion: 3,
        layout: { issueName: "wt-{number}", prName: "wt-{number}" },
      }),
    ).toThrow(/must not render the same directory/);
    expect(() =>
      validateConfig({
        schemaVersion: 3,
        ports: { issueBase: 3101, prBase: 3150, modulo: 90 },
      }),
    ).toThrow(/must not overlap/);
    expect(() => validateConfig({ schemaVersion: 3, ports: { primary: 3110 } })).toThrow(
      /ports\.primary/,
    );
  });

  test("packaged JSON schema documents the schema v3 runtime contract", () => {
    interface SchemaNode {
      enum?: unknown;
      const?: unknown;
      items?: SchemaNode;
      properties?: Record<string, SchemaNode>;
    }
    const schema = JSON.parse(
      readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
    ) as { properties?: Record<string, SchemaNode> };
    expect(schema.properties?.schemaVersion?.enum).toEqual([2, 3]);
    expect(schema.properties?.agents?.properties?.targets?.items?.enum).toEqual([
      "devin",
      "claude",
      "codex",
      "cursor",
      "windsurf",
      "gemini",
      "manual",
    ]);
    expect(schema.properties?.provider?.properties?.type?.const).toBe("github");
    for (const key of ["agents", "provider", "layout", "ports"]) {
      expect(schema.properties?.[key], key).toBeDefined();
    }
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

  test("rejects non-portable Windows path segments in concrete filesystem configuration", () => {
    for (const badPath of [
      "bad:name.txt",
      "trailing.",
      "trailing ",
      "CON.txt",
      "com1",
      "bad\u0007name",
    ]) {
      expect(
        () =>
          validateConfig({
            schemaVersion: 3,
            worktree: { copyFiles: [{ from: ".env.example", to: badPath }] },
          }),
        badPath,
      ).toThrow(/non-portable/);
    }
    expect(() =>
      validateConfig({
        schemaVersion: 3,
        worktree: {
          setupCommands: [{ executable: "node", ifFileExists: "scripts/bad|name.js" }],
        },
      }),
    ).toThrow(/non-portable/);
    expect(() => validateConfig({ schemaVersion: 3, projectDocs: ["docs/NUL.md"] })).toThrow(
      /non-portable/,
    );
    expect(() =>
      validateConfig({ schemaVersion: 3, maintenance: { notesPath: "notes/file?.md" } }),
    ).toThrow(/non-portable/);
  });

  test("validates worktree parent segments while exempting required parent traversal", () => {
    expect(
      validateConfig({ schemaVersion: 3, layout: { worktreeParent: "../factory-worktrees" } })
        .layout.worktreeParent,
    ).toBe("../factory-worktrees");
    expect(() =>
      validateConfig({ schemaVersion: 3, layout: { worktreeParent: "../CON" } }),
    ).toThrow(/reserved Windows device/);
    expect(() =>
      validateConfig({ schemaVersion: 3, layout: { worktreeParent: "../bad<parent" } }),
    ).toThrow(/non-portable/);
  });

  test("rejects non-portable worktree name templates", () => {
    for (const badTemplate of ["wt-{number}?", "{repo}-wt-{number}.", "CON-{number}:"]) {
      expect(
        () => validateConfig({ schemaVersion: 3, layout: { issueName: badTemplate } }),
        badTemplate,
      ).toThrow(/non-portable|safe directory name/);
    }
  });

  test("rejects exact case Unicode-normalization and separator copy destination collisions", () => {
    const collisions: Array<[string, string]> = [
      [".env.local", ".env.local"],
      [".env.local", ".ENV.LOCAL"],
      ["dir/config.json", "dir\\config.json"],
      ["dir/config.json", "dir/./config.json"],
      ["cafe\u0301.txt", "caf\u00e9.txt"],
    ];
    for (const [first, second] of collisions) {
      expect(
        () =>
          validateConfig({
            schemaVersion: 3,
            worktree: {
              copyFiles: [
                { from: ".env.example", to: first },
                { from: ".env.example", to: second },
              ],
            },
          }),
        `${first} vs ${second}`,
      ).toThrow(/collides/);
    }
  });

  test("does not apply portable path validation to advisory risk path patterns", () => {
    const config = validateConfig({
      schemaVersion: 3,
      risk: { label: "risk:high", paths: ["src/**/*.ts", "generated?<file>"] },
    });
    expect(config.risk.paths).toEqual(["src/**/*.ts", "generated?<file>"]);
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
