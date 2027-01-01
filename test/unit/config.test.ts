import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_CONFIG,
  loadBaseConfig,
  loadConfig,
  loadConfigWithProvenance,
  classifyConfigRuntimeCompatibility,
  assertApprovedModel,
  validateConfig as validateConfigRaw,
  validateLocalConfigOverride,
} from "../../src/core/config.js";
import { factoryErrorCode } from "../../src/core/errors.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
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

  test("requires exactly schemaVersion 1", () => {
    expect(validateConfig({ schemaVersion: 1 }).schemaVersion).toBe(1);
    for (const schemaVersion of [2, 3, 4, 5, 1.5, "1"]) {
      expect(() => validateConfig({ schemaVersion })).toThrow(
        /unsupported factory config schemaVersion.*requires exactly schemaVersion: 1/,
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
    expect(schema.properties?.schemaVersion?.const).toBe(1);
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

  test("normalizes plain-string and conditional project documents", () => {
    const config = validateConfig({
      projectDocs: [
        "AGENTS.md",
        {
          path: "docs/factory-improvement.md",
          retrieval: "on-demand",
          trigger: "a non-blocking factory improvement discovery is captured or reported",
          cue: "Final factory reports include a `Factory improvement candidates` section, using `None` when no substantial candidates were found; read the full document before reporting any candidate.",
        },
      ],
    });

    expect(config.projectDocs).toEqual([
      { path: "AGENTS.md", retrieval: "upfront" },
      {
        path: "docs/factory-improvement.md",
        retrieval: "on-demand",
        trigger: "a non-blocking factory improvement discovery is captured or reported",
        cue: "Final factory reports include a `Factory improvement candidates` section, using `None` when no substantial candidates were found; read the full document before reporting any candidate.",
      },
    ]);
    expect(() => validateConfig(config)).not.toThrow();
  });

  test("accepts machine-readable hook runtime compatibility feature declarations", () => {
    const config = validateConfig({
      runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
      projectDocs: [
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
          cue: "Compact deterministic cue.",
        },
      ],
    });

    expect(config.runtimeCompatibility).toEqual({
      requiredFeatures: ["project-docs-object-form"],
    });
  });

  test("rejects malformed runtime compatibility declarations", () => {
    for (const input of [
      { runtimeCompatibility: "project-docs-object-form" },
      { runtimeCompatibility: { unknown: true } },
      { runtimeCompatibility: { requiredFeatures: "project-docs-object-form" } },
      { runtimeCompatibility: { requiredFeatures: [42] } },
      { runtimeCompatibility: { requiredFeatures: [""] } },
      { runtimeCompatibility: { requiredFeatures: ["FeatureWithUppercase"] } },
      {
        runtimeCompatibility: {
          requiredFeatures: ["project-docs-object-form", "project-docs-object-form"],
        },
      },
    ]) {
      expect(() => validateConfig(input), JSON.stringify(input)).toThrow(/runtimeCompatibility/);
    }
  });

  test("rejects unknown runtime compatibility features with a typed compatibility error", () => {
    let code;
    try {
      validateConfig({
        runtimeCompatibility: { requiredFeatures: ["future-additive-form"] },
        futureAdditiveConfiguration: { enabled: true },
      });
    } catch (error) {
      code = factoryErrorCode(error);
    }
    expect(code).toBe("CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED");
  });

  test("classifies runtime compatibility without feature-specific parser messages", () => {
    const conditional = {
      path: "docs/conditional.md",
      retrieval: "on-demand",
      trigger: "the documented condition occurs",
      cue: "Compact deterministic cue.",
    };
    const knownNewerInput = {
      schemaVersion: 1,
      runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
      projectDocs: ["AGENTS.md", conditional],
    };
    expect(
      classifyConfigRuntimeCompatibility(new Error("legacy parser failure"), knownNewerInput),
    ).toMatchObject({
      isCompatibility: true,
      legacyProjectDocsObjectForm: true,
    });
    const legacyInputWithoutDeclaration = {
      schemaVersion: knownNewerInput.schemaVersion,
      projectDocs: knownNewerInput.projectDocs,
    };
    expect(
      classifyConfigRuntimeCompatibility(
        new Error("legacy parser failure"),
        legacyInputWithoutDeclaration,
      ),
    ).toMatchObject({
      isCompatibility: true,
      legacyProjectDocsObjectForm: true,
    });

    const futureInput = {
      runtimeCompatibility: { requiredFeatures: ["future-additive-form"] },
      futureAdditiveConfiguration: { enabled: true },
    };
    expect(
      classifyConfigRuntimeCompatibility(new Error("future config form"), futureInput),
    ).toMatchObject({
      isCompatibility: true,
      unsupportedFeatures: ["future-additive-form"],
    });
    expect(
      classifyConfigRuntimeCompatibility(new Error("malformed compatibility declaration"), {
        runtimeCompatibility: { requiredFeatures: ["FeatureWithUppercase"] },
      }).isCompatibility,
    ).toBe(false);

    const malformedInput = {
      projectDocs: [{ ...conditional, cue: " " }],
    };
    expect(
      classifyConfigRuntimeCompatibility(new Error("parse failure"), malformedInput),
    ).toMatchObject({
      isCompatibility: false,
    });
  });

  test("rejects invalid conditional project document shapes", () => {
    const validConditional = {
      path: "docs/conditional.md",
      retrieval: "on-demand",
      trigger: "the documented condition occurs",
      cue: "Compact deterministic cue.",
    };
    for (const projectDocs of [
      [42],
      [{ path: "docs/conditional.md" }],
      [{ ...validConditional, retrieval: "sometimes" }],
      [{ ...validConditional, trigger: undefined }],
      [{ ...validConditional, cue: undefined }],
      [{ ...validConditional, trigger: " " }],
      [{ ...validConditional, cue: " " }],
      [{ ...validConditional, trigger: "line\nbreak" }],
      [{ ...validConditional, cue: "line\nbreak" }],
      [{ ...validConditional, trigger: `${"x".repeat(501)}` }],
      [{ ...validConditional, cue: `${"x".repeat(501)}` }],
      [{ path: "docs/required.md", retrieval: "upfront", trigger: "never" }],
      [{ path: "docs/required.md", retrieval: "upfront", cue: "not needed" }],
      [{ ...validConditional, unknown: true }],
      [{ ...validConditional, path: "../outside.md" }],
    ]) {
      expect(() => validateConfig({ projectDocs }), JSON.stringify(projectDocs)).toThrow(
        /projectDocs/,
      );
    }
  });

  test("accepts valid path scopes, normalizes prefixes, and permits intentional overlap", () => {
    const config = validateConfig({
      pathScopes: {
        "packages\\app\\": {
          verifyCommand: {
            executable: "npm",
            args: ["--prefix", "packages/app", "run", "verify"],
          },
          setupCommands: [{ shellCommand: "npm --prefix packages/app ci" }],
        },
        packages: {
          verifyCommand: { shellCommand: "npm run verify:packages" },
        },
        "packages/api": {
          verifyCommand: { executable: "make", args: ["-C", "packages/api", "verify"] },
        },
      },
    });

    expect(Object.keys(config.pathScopes)).toEqual(["packages", "packages/api", "packages/app"]);
    expect(config.pathScopes["packages/app"]?.verifyCommand).toEqual({
      executable: "npm",
      args: ["--prefix", "packages/app", "run", "verify"],
    });
    expect(config.pathScopes["packages/app"]?.setupCommands[0]?.shellCommand).toBe(
      "npm --prefix packages/app ci",
    );
  });

  test("normalized path-scope output remains valid effective config", () => {
    const normalized = validateConfig({
      verifyCommand: "npm run verify",
      pathScopes: {
        "packages\\app": {
          verifyCommand: { executable: "npm", args: ["run", "verify"] },
          setupCommands: [{ executable: "npm", args: ["ci"] }],
        },
      },
    });
    expect(() => validateConfig(normalized)).not.toThrow();
    expect(validateConfig(normalized).pathScopes).toEqual(normalized.pathScopes);
  });

  test("rejects invalid path-scope shapes, prefixes, and normalized collisions", () => {
    const validCommand = { executable: "node", args: ["--version"] };
    for (const input of [
      { pathScopes: [] },
      { pathScopes: { "": { verifyCommand: validCommand } } },
      { pathScopes: { ".": { verifyCommand: validCommand } } },
      { pathScopes: { "../outside": { verifyCommand: validCommand } } },
      { pathScopes: { "/absolute": { verifyCommand: validCommand } } },
      { pathScopes: { "C:/absolute": { verifyCommand: validCommand } } },
      { pathScopes: { "bad|prefix": { verifyCommand: validCommand } } },
      { pathScopes: { "packages/app": { verifyCommand: "npm test" } } },
      {
        pathScopes: {
          "packages/app": { verifyCommand: { executable: "npm", shellCommand: "npm test" } },
        },
      },
      {
        pathScopes: {
          "packages/app": { verifyCommand: { shellCommand: "npm test", args: ["x"] } },
        },
      },
      { pathScopes: { "packages/app": { verifyCommand: validCommand, unknown: true } } },
      { pathScopes: { "packages/app": { setupCommands: [] } } },
      {
        pathScopes: {
          "packages/app": { verifyCommand: validCommand },
          "packages\\app": { verifyCommand: validCommand },
        },
      },
      {
        pathScopes: {
          "packages/app": { verifyCommand: validCommand },
          "Packages/app": { verifyCommand: validCommand },
        },
      },
    ]) {
      expect(() => validateConfig(input), JSON.stringify(input)).toThrow(
        /pathScopes|relative path|non-portable|collides/,
      );
    }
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
    for (const label of ["factory:ready", "Factory:In-Review", "factory:draft"]) {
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
      JSON.stringify({ schemaVersion: 1, baseBranch: "trunk" }),
    );
    expect(loadConfig(dir).baseBranch).toBe("trunk");
  });

  test("emits explicit errors for obsolete config fields and command strings", () => {
    expect(() => validateConfig({ schemaVersion: 3 })).toThrow(
      /unsupported factory config schemaVersion/,
    );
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

describe("local configuration overlay", () => {
  function writeConfigs(
    dir: string,
    committed: Record<string, unknown>,
    local: Record<string, unknown>,
  ): void {
    mkdirSync(path.join(dir, ".factory"), { recursive: true });
    writeFileSync(
      path.join(dir, ".factory", "config.json"),
      `${JSON.stringify({ schemaVersion: 1, ...committed }, null, 2)}
`,
    );
    writeFileSync(
      path.join(dir, ".factory", "config.local.json"),
      `${JSON.stringify({ schemaVersion: 1, ...local }, null, 2)}
`,
    );
  }

  test("merges bounded machine preferences and exposes override provenance", () => {
    const dir = tempDir();
    writeConfigs(
      dir,
      {
        ports: { primary: 3100, issueBase: 3101, prBase: 3201, modulo: 90 },
        provider: { fetch: true },
      },
      {
        layout: { worktreeParent: "../factory-worktrees" },
        ports: { primary: 4100 },
        provider: { fetch: false },
      },
    );

    const resolution = loadConfigWithProvenance(dir);
    expect(resolution.config.layout.worktreeParent).toBe("../factory-worktrees");
    expect(resolution.config.ports.primary).toBe(4100);
    expect(resolution.config.provider.fetch).toBe(false);
    expect(resolution.localConfigPath).toBe(path.join(dir, ".factory", "config.local.json"));
    expect(resolution.localOverrides).toEqual([
      "layout.worktreeParent",
      "ports.primary",
      "provider.fetch",
    ]);
    expect(resolution.explicitKeys).toContain("ports.primary");

    const committedOnly = loadBaseConfig(dir);
    expect(committedOnly.layout.worktreeParent).toBe(DEFAULT_CONFIG.layout.worktreeParent);
    expect(committedOnly.ports.primary).toBe(3100);
    expect(committedOnly.provider.fetch).toBe(true);
  });

  test("permits switching between viable non-none isolation providers", () => {
    const dir = tempDir();
    writeConfigs(
      dir,
      {
        isolation: { provider: "docker", image: "node:22-bookworm-slim" },
      },
      { isolation: { provider: "podman" } },
    );
    expect(loadConfig(dir).isolation.provider).toBe("podman");
    expect(loadBaseConfig(dir).isolation.provider).toBe("docker");
  });

  test("rejects policy keys, unknown keys, and disabling isolation locally", () => {
    for (const input of [
      { schemaVersion: 1, security: { prExecutionMode: "host" } },
      { schemaVersion: 1, security: { approvedModels: ["x"] } },
      { schemaVersion: 1, security: { extendedHooks: true } },
      { schemaVersion: 1, agents: { targets: ["devin"] } },
      { schemaVersion: 1, verifyCommand: "npm test" },
      { schemaVersion: 1, pathScopes: {} },
      { schemaVersion: 1, unknown: true },
      { schemaVersion: 1, isolation: { provider: "none" } },
    ]) {
      expect(() => validateLocalConfigOverride(input), JSON.stringify(input)).toThrow(
        /local config|unknown field|isolation\.provider/,
      );
    }
  });

  test("rejects provider switches that the committed configuration cannot support", () => {
    const dir = tempDir();
    writeConfigs(dir, {}, { isolation: { provider: "docker" } });
    expect(() => loadConfig(dir)).toThrow(/cannot change isolation\.provider/);

    const dockerWithoutImage = tempDir();
    writeConfigs(
      dockerWithoutImage,
      {
        isolation: {
          provider: "custom",
          customRunner: { executable: "runner", args: ["{worktree}", "{command}"] },
        },
      },
      { isolation: { provider: "docker" } },
    );
    expect(() => loadConfig(dockerWithoutImage)).toThrow(/does not provide isolation\.image/);
  });

  test("revalidates cross-field port constraints after merging", () => {
    const dir = tempDir();
    writeConfigs(dir, {}, { ports: { prBase: 3150 } });
    expect(() => loadConfig(dir)).toThrow(/combined committed and local factory configuration/);
    expect(() => loadConfig(dir)).toThrow(/ranges must not overlap/);
    expect(loadBaseConfig(dir).ports.prBase).toBe(DEFAULT_CONFIG.ports.prBase);
  });

  test.skipIf(process.platform === "win32")("refuses to read a symlinked local config path", () => {
    const dir = tempDir();
    writeConfigs(dir, {}, { ports: { primary: 4100 } });
    const localPath = path.join(dir, ".factory", "config.local.json");
    const outside = path.join(dir, "outside-local-config.json");
    rmSync(localPath);
    writeFileSync(outside, `${JSON.stringify({ schemaVersion: 1, ports: { primary: 4100 } })}\n`);
    symlinkSync(outside, localPath);

    expect(() => loadConfigWithProvenance(dir)).toThrow(/symlink/);
  });
});

describe("security.approvedModels and security.extendedHooks", () => {
  test("default to an empty allowlist and disabled extended hooks", () => {
    const config = validateConfig({});
    expect(config.security.approvedModels).toEqual([]);
    expect(config.security.extendedHooks).toBe(false);
  });

  test("accept compact unique model identifiers and reject malformed allowlists", () => {
    expect(
      validateConfig({ security: { approvedModels: ["claude-sonnet-4-5", "openai/gpt-5.1:high"] } })
        .security.approvedModels,
    ).toEqual(["claude-sonnet-4-5", "openai/gpt-5.1:high"]);
    for (const approvedModels of [[""], ["a b"], ["a", "a"], ["x".repeat(129)], "gpt", [1]]) {
      expect(
        () => validateConfig({ security: { approvedModels } }),
        JSON.stringify(approvedModels),
      ).toThrow(/security\.approvedModels/);
    }
    expect(() => validateConfig({ security: { extendedHooks: "yes" } })).toThrow(
      /security\.extendedHooks/,
    );
  });

  test("register the runtime compatibility features", () => {
    const config = validateConfig({
      runtimeCompatibility: {
        requiredFeatures: ["security-approved-models", "security-extended-hooks"],
      },
    });
    expect(config.runtimeCompatibility.requiredFeatures).toHaveLength(2);
  });

  test("assertApprovedModel allows anything when empty and fails closed otherwise", () => {
    const open = validateConfig({});
    expect(() => assertApprovedModel(open, undefined)).not.toThrow();
    expect(() => assertApprovedModel(open, "any-model")).not.toThrow();
    const strict = validateConfig({ security: { approvedModels: ["gpt-5"] } });
    expect(() => assertApprovedModel(strict, "gpt-5")).not.toThrow();
    for (const model of [undefined, "other"]) {
      try {
        assertApprovedModel(strict, model);
        expect.unreachable();
      } catch (error) {
        expect(factoryErrorCode(error)).toBe("INVALID_INPUT");
      }
    }
  });
});
