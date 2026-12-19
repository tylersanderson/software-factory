import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_CONFIG,
  loadConfig,
  validateConfig as validateConfigRaw,
} from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 4, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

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
    const config = validateConfig({});
    expect(config.baseBranch).toBe("main");
    expect(config.worktree.prCheckout).toBe("trusted-authors");
    expect(config.worktree.prSetup).toBe("never");
    expect(config.maxRepairCycles).toBe(3);
  });

  test("requires exactly schemaVersion 4 with migration-oriented errors", () => {
    expect(validateConfig({ schemaVersion: 4 }).schemaVersion).toBe(4);
    for (const schemaVersion of [1, 2, 3, 5, 4.5, "4"]) {
      expect(() => validateConfig({ schemaVersion })).toThrow(
        /unsupported factory config schemaVersion.*requires exactly schemaVersion: 4/,
      );
    }
    expect(() => validateConfigRaw({})).toThrow(/missing schemaVersion/);
    expect(() => validateConfigRaw({ baseBranch: "main" })).toThrow(/schemaVersion/);
  });

  test("rejects baseBranch values that are not valid git branch names", () => {
    for (const baseBranch of [
      "foo//bar",
      "main/",
      "main.",
      "main.lock",
      "release/foo.lock",
      "feat@{x}",
      "bad..dots",
    ]) {
      expect(() => validateConfig({ baseBranch })).toThrow(/baseBranch/);
    }
    for (const baseBranch of ["main", "release/1.0", "trunk"]) {
      expect(validateConfig({ baseBranch }).baseBranch).toBe(baseBranch);
    }
  });

  test("accepts current agent, provider, layout, and port configuration", () => {
    const config = validateConfig({
      agents: { targets: ["claude", "manual"], hooks: true, skills: true, instructions: false },
      provider: { type: "github", remote: "upstream", fetch: false },
      layout: {
        worktreeParent: "../factory-worktrees",
        issueName: "issue-{number}-{repo}",
        prName: "pr-{number}-{repo}",
      },
      ports: { primary: 4100, issueBase: 4101, prBase: 4301, modulo: 80 },
    });
    expect(config.agents.targets).toEqual(["claude", "manual"]);
    expect(config.provider.remote).toBe("upstream");
    expect(config.provider.fetch).toBe(false);
    expect(config.layout.issueName).toBe("issue-{number}-{repo}");
    expect(config.ports.modulo).toBe(80);
  });

  test("normalizes omitted integration sections with current defaults", () => {
    const config = validateConfig({});
    expect(config.agents.targets).toEqual(["devin"]);
    expect(config.provider).toEqual({ type: "github", remote: "origin", fetch: true });
    expect(config.layout.worktreeParent).toBe("..");
    expect(config.ports.issueBase).toBe(3101);
  });

  test("rejects invalid topology and agent values", () => {
    expect(() => validateConfig({ agents: { targets: ["unknown"] } })).toThrow(/agents\.targets/);
    expect(() => validateConfig({ agents: { targets: ["claude", "claude"] } })).toThrow(
      /duplicate/,
    );
    expect(() => validateConfig({ provider: { type: "gitlab" } })).toThrow(/provider\.type/);
    expect(() => validateConfig({ layout: { issueName: "missing-number" } })).toThrow(/\{number\}/);
    expect(() => validateConfig({ layout: { worktreeParent: "." } })).toThrow(
      /outside the primary checkout/,
    );
    expect(() =>
      validateConfig({
        layout: { issueName: "wt-{number}", prName: "wt-{number}" },
      }),
    ).toThrow(/must not render the same directory/);
    expect(() =>
      validateConfig({
        ports: { issueBase: 3101, prBase: 3150, modulo: 90 },
      }),
    ).toThrow(/must not overlap/);
    expect(() => validateConfig({ ports: { primary: 3110 } })).toThrow(/ports\.primary/);
  });

  test("packaged JSON schema documents the current runtime contract", () => {
    interface SchemaNode {
      enum?: unknown;
      const?: unknown;
      items?: SchemaNode;
      properties?: Record<string, SchemaNode>;
    }
    const schema = JSON.parse(
      readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
    ) as { properties?: Record<string, SchemaNode> };
    expect(schema.properties?.schemaVersion?.const).toBe(4);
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
    expect(() => validateConfig({ worktree: { prSetup: "sometimes" } })).toThrow(/prSetup/);
  });

  test("rejects nested config sections with scalar types", () => {
    expect(() => validateConfig({ worktree: "bad" })).toThrow(/worktree must be an object/);
    expect(() => validateConfig({ review: "bad" })).toThrow(/review must be an object/);
  });

  test("rejects absolute and escaping paths in file-oriented configuration", () => {
    expect(() =>
      validateConfig({
        worktree: { copyFiles: [{ from: "../secret", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
    expect(() =>
      validateConfig({
        worktree: { copyFiles: [{ from: ".env.example", to: "/tmp/out" }] },
      }),
    ).toThrow(/relative path/);
    expect(() => validateConfig({ projectDocs: ["../outside.md"] })).toThrow(/relative path/);
    expect(() =>
      validateConfig({
        worktree: { copyFiles: [{ from: "C:foo", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
    expect(() =>
      validateConfig({
        worktree: { copyFiles: [{ from: "C:/foo", to: ".env.local" }] },
      }),
    ).toThrow(/relative path/);
  });

  test("rejects empty setup commands and non-file copy paths", () => {
    expect(() => validateConfig({ worktree: { setupCommands: [{ executable: "  " }] } })).toThrow(
      /must not be empty/,
    );
    expect(() =>
      validateConfig({
        worktree: { setupCommands: [{ shellCommand: "npm ci", args: ["--x"] }] },
      }),
    ).toThrow(/args is not allowed/);
    expect(() => validateConfig({ worktree: { copyFiles: [{ from: ".", to: ".env" }] } })).toThrow(
      /file path/,
    );
    expect(() =>
      validateConfig({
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
            worktree: { copyFiles: [{ from: ".env.example", to: badPath }] },
          }),
        badPath,
      ).toThrow(/non-portable/);
    }
    expect(() =>
      validateConfig({
        worktree: {
          setupCommands: [{ executable: "node", ifFileExists: "scripts/bad|name.js" }],
        },
      }),
    ).toThrow(/non-portable/);
    expect(() => validateConfig({ projectDocs: ["docs/NUL.md"] })).toThrow(/non-portable/);
    expect(() => validateConfig({ maintenance: { notesPath: "notes/file?.md" } })).toThrow(
      /non-portable/,
    );
  });

  test("validates worktree parent segments while exempting required parent traversal", () => {
    expect(
      validateConfig({ layout: { worktreeParent: "../factory-worktrees" } }).layout.worktreeParent,
    ).toBe("../factory-worktrees");
    expect(() => validateConfig({ layout: { worktreeParent: "../CON" } })).toThrow(
      /reserved Windows device/,
    );
    expect(() => validateConfig({ layout: { worktreeParent: "../bad<parent" } })).toThrow(
      /non-portable/,
    );
  });

  test("rejects non-portable worktree name templates", () => {
    for (const badTemplate of ["wt-{number}?", "{repo}-wt-{number}.", "CON-{number}:"]) {
      expect(() => validateConfig({ layout: { issueName: badTemplate } }), badTemplate).toThrow(
        /non-portable|safe directory name/,
      );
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
      risk: { label: "risk:high", paths: ["src/**/*.ts", "generated?<file>"] },
    });
    expect(config.risk.paths).toEqual(["src/**/*.ts", "generated?<file>"]);
  });

  test("keeps risk labels disjoint from lifecycle labels", () => {
    for (const label of ["factory:ready", "Factory:In-Review", "spec:draft"]) {
      expect(() => validateConfig({ risk: { label } }), label).toThrow(/lifecycle label/);
    }
  });

  test("rejects ambiguous relative custom runner executable paths", () => {
    for (const executable of ["scripts/runner", "./runner", "../runner", "C:runner"]) {
      expect(
        () =>
          validateConfig({
            isolation: {
              provider: "custom",
              customRunner: { executable, args: ["{worktree}", "{command}"] },
            },
          }),
        executable,
      ).toThrow(/absolute executable path or a bare command name/);
    }
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: { executable: "company-sandbox", args: ["{worktree}", "{command}"] },
      },
    });
    expect(config.isolation.customRunner.executable).toBe("company-sandbox");
  });

  test("loads config from .factory/config.json and defaults when absent", () => {
    const dir = tempDir();
    expect(loadConfig(dir)).toEqual(DEFAULT_CONFIG);
    mkdirSync(path.join(dir, ".factory"), { recursive: true });
    writeFileSync(
      path.join(dir, ".factory", "config.json"),
      JSON.stringify({ schemaVersion: 4, baseBranch: "trunk" }),
    );
    expect(loadConfig(dir).baseBranch).toBe("trunk");
  });

  test("emits migration-oriented errors for obsolete config fields and command strings", () => {
    expect(() => validateConfig({ schemaVersion: 3 })).toThrow(/never migrated silently/);
    expect(() => validateConfig({ worktree: { setupCommands: [{ command: "npm ci" }] } })).toThrow(
      /command is unsupported/,
    );
  });

  test("rejects invalid setup timeout and passEnv values", () => {
    for (const timeoutSeconds of [0, -1, 1.5, 3601]) {
      expect(() =>
        validateConfig({
          worktree: { setupCommands: [{ executable: "npm", timeoutSeconds }] },
        }),
      ).toThrow(/timeoutSeconds/);
    }
    expect(() =>
      validateConfig({
        worktree: { setupCommands: [{ executable: "npm", passEnv: ["BAD-NAME"] }] },
      }),
    ).toThrow(/environment variable name/);
  });

  test("rejects UNC-like, NUL-containing, and backslash escaping paths", () => {
    for (const from of ["\\\\server\\share", "C:\\foo", "safe\\..\\outside", "bad\0path"]) {
      expect(
        () =>
          validateConfig({
            worktree: { copyFiles: [{ from, to: ".env.local" }] },
          }),
        from,
      ).toThrow(/relative path/);
    }
  });
});
