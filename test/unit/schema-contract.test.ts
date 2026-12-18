import type { Ajv2020 as Ajv2020Instance, Options as AjvOptions } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js").default as new (
  options?: AjvOptions,
) => Ajv2020Instance;

const schema = JSON.parse(
  readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
) as object;

function validator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile(schema);
}

function withCurrentVersion(input: unknown): unknown {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    if (!("schemaVersion" in record)) return { schemaVersion: 4, ...record };
  }
  return input;
}

function expectInvalid(input: unknown): void {
  const validate = validator();
  const versioned = withCurrentVersion(input);
  expect(validate(versioned), JSON.stringify(validate.errors)).toBe(false);
}

function runtimeAccepts(input: unknown): boolean {
  try {
    validateConfig(input);
    return true;
  } catch {
    return false;
  }
}

function expectParity(inputs: unknown[]): void {
  const validate = validator();
  const divergences: string[] = [];
  for (const rawInput of inputs) {
    const input = withCurrentVersion(rawInput);
    const schemaResult = validate(input);
    const runtimeResult = runtimeAccepts(input);
    if (schemaResult !== runtimeResult) {
      divergences.push(`${JSON.stringify(input)}: schema=${schemaResult} runtime=${runtimeResult}`);
    }
  }
  expect(divergences, `schema/runtime divergences:\n${divergences.join("\n")}`).toEqual([]);
}

describe("published JSON schema contract", () => {
  test("schema compiles as draft 2020-12 and accepts published examples", () => {
    const validate = validator();
    for (const example of ["node-project", "non-node-project"]) {
      const raw = JSON.parse(
        readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8"),
      ) as unknown;
      expect(validate(raw), `${example}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  test("accepts representative runtime-valid current configuration", () => {
    const input = {
      schemaVersion: 4,
      agents: { targets: ["devin", "claude"], hooks: true, skills: true, instructions: false },
      provider: { type: "github", remote: "upstream", fetch: false },
      layout: {
        worktreeParent: "../factory-worktrees",
        issueName: "issue-{number}-{repo}",
        prName: "pr-{number}-{repo}",
      },
      ports: { primary: 4100, issueBase: 4101, prBase: 4301, modulo: 80 },
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [
          {
            executable: "npm",
            args: ["ci"],
            ifFileExists: "package-lock.json",
            ifMissing: "node_modules",
            timeoutSeconds: 600,
            passEnv: ["CI"],
          },
          { shellCommand: "make bootstrap", timeoutSeconds: 60 },
        ],
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["maintainer"],
        prExceptionMode: "artifact",
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
      isolation: {
        provider: "custom",
        network: "none",
        pull: "missing",
        readOnlyRootfs: true,
        memory: "2g",
        pidsLimit: 256,
        timeoutSeconds: 1800,
        customRunner: {
          executable: "company-sandbox",
          args: ["run", "{worktree}", "{command}"],
        },
      },
      risk: { label: "risk:high", paths: ["src/db"] },
      maintenance: { notesPath: "docs/factory.md" },
      review: { required: true, skill: "factory-review" },
      maxRepairCycles: 3,
    };
    expect(validator()(input)).toBe(true);
    expect(() => validateConfig(input)).not.toThrow();
  });

  test("schema descriptions document portable filename validation boundaries", () => {
    const typedSchema = schema as {
      $defs?: { relativePath?: { description?: string } };
      properties?: {
        layout?: {
          properties?: {
            worktreeParent?: { description?: string };
            issueName?: { description?: string };
          };
        };
        worktree?: {
          properties?: {
            copyFiles?: { items?: { properties?: { to?: { description?: string } } } };
          };
        };
      };
    };
    expect(typedSchema.$defs?.relativePath?.description).toContain(
      "reserved Windows device basenames",
    );
    expect(typedSchema.properties?.layout?.properties?.worktreeParent?.description).toContain(
      "portable filenames",
    );
    expect(typedSchema.properties?.layout?.properties?.issueName?.description).toContain(
      "final rendered name",
    );
    expect(
      typedSchema.properties?.worktree?.properties?.copyFiles?.items?.properties?.to?.description,
    ).toContain("Unicode NFC");
  });

  test("rejects invalid trust, timeout, path, and topology scalar values", () => {
    for (const input of [
      { worktree: { prSetup: "sometimes" } },
      { worktree: { prCheckout: "everyone" } },
      { security: { lifecycleMode: "loose" } },
      { security: { prExceptionMode: "flags" } },
      { isolation: { provider: "docker", network: "host" } },
      { isolation: { memory: "lots" } },
      { risk: { label: "factory:ready" } },
      { worktree: { setupCommands: [{ executable: "npm", timeoutSeconds: 0 }] } },
      {
        worktree: { setupCommands: [{ shellCommand: "make x", timeoutSeconds: 3601 }] },
      },
      { worktree: { copyFiles: [{ from: "../secret", to: ".env" }] } },
      { worktree: { copyFiles: [{ from: "C:/secret", to: ".env" }] } },
      { projectDocs: ["../outside.md"] },
      { maintenance: { notesPath: "/absolute.md" } },
    ]) {
      expectInvalid(input);
    }
  });

  test("rejects ambiguous setup command shapes and unknown fields", () => {
    for (const input of [
      {
        worktree: { setupCommands: [{ executable: "npm", shellCommand: "npm ci" }] },
      },
      {
        worktree: { setupCommands: [{ shellCommand: "npm ci", args: ["--production"] }] },
      },
      { worktree: { setupCommands: [{ executable: "npm", unknown: true }] } },
      { unknownTopLevel: true },
    ]) {
      expectInvalid(input);
    }
  });

  test("rejects invalid passEnv names and duplicate agent targets", () => {
    expectInvalid({
      worktree: { setupCommands: [{ executable: "npm", passEnv: ["1BAD"] }] },
    });
    expectInvalid({ agents: { targets: ["claude", "claude"] } });
  });

  test("schema and runtime validator agree across a broad valid/invalid corpus", () => {
    expectParity([
      {},
      { baseBranch: "main" },
      { baseBranch: "" },
      { baseBranch: 42 },
      { baseBranch: "bad branch" },
      { baseBranch: "foo//bar" },
      { baseBranch: "foo/" },
      { baseBranch: "foo." },
      { baseBranch: "foo.lock" },
      { baseBranch: "foo/bar.lock" },
      { baseBranch: "foo.lock/bar" },
      { baseBranch: "foo@{bar" },
      { baseBranch: "release/2024.01" },
      { baseBranch: "foo..bar" },
      { schemaVersion: 1 },
      { schemaVersion: 4 },
      { agents: { targets: ["devin"] } },
      { agents: { targets: ["devin", "claude", "cursor", "windsurf", "codex", "gemini"] } },
      { agents: { targets: [] } },
      { agents: { targets: ["unknown-host"] } },
      { agents: { targets: ["claude", "claude"] } },
      { agents: { targets: "devin" } },
      { agents: { hooks: true, skills: false, instructions: true } },
      { agents: { hooks: "yes" } },
      { provider: { type: "github" } },
      { provider: { type: "none" } },
      { provider: { type: "gitlab" } },
      { provider: { remote: "upstream", fetch: false } },
      { provider: { remote: "" } },
      { provider: { fetch: "no" } },
      { layout: { worktreeParent: "../wt" } },
      { layout: { worktreeParent: "/abs/path" } },
      { layout: { worktreeParent: "../bad space" } },
      { layout: { issueName: "issue-{number}-{repo}" } },
      { layout: { issueName: "issue-{unknown}" } },
      { layout: { issueName: "" } },
      { layout: { prName: "pr-{number}" } },
      { ports: { primary: 4100, issueBase: 4101, prBase: 4301, modulo: 80 } },
      { ports: { primary: 0 } },
      { ports: { primary: 65536 } },
      { ports: { primary: 1023 } },
      { ports: { modulo: 0 } },
      { ports: { modulo: -1 } },
      { ports: { modulo: 1001 } },
      { ports: { primary: "4100" } },
      {
        worktree: {
          copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        },
      },
      { worktree: { copyFiles: [{ from: ".env.example", to: ".env" }] } },
      { worktree: { copyFiles: [{ from: "../secret", to: ".env" }] } },
      { worktree: { copyFiles: [{ from: "C:/secret", to: ".env" }] } },
      { worktree: { copyFiles: [{ from: ".env.example" }] } },
      { worktree: { copyFiles: [] } },
      { worktree: { setupCommands: [{ executable: "npm", args: ["ci"] }] } },
      { worktree: { setupCommands: [{ executable: "npm" }] } },
      { worktree: { setupCommands: [{ shellCommand: "make bootstrap" }] } },
      { worktree: { setupCommands: [{ executable: "npm", shellCommand: "npm ci" }] } },
      { worktree: { setupCommands: [{ shellCommand: "npm ci", args: ["x"] }] } },
      { worktree: { setupCommands: [{ executable: "" }] } },
      { worktree: { setupCommands: [{ executable: "npm", timeoutSeconds: 0 }] } },
      { worktree: { setupCommands: [{ shellCommand: "make x", timeoutSeconds: 3601 }] } },
      { worktree: { setupCommands: [{ executable: "npm", timeoutSeconds: 3600 }] } },
      { worktree: { setupCommands: [{ executable: "npm", passEnv: ["CI"] }] } },
      { worktree: { setupCommands: [{ executable: "npm", passEnv: ["1BAD"] }] } },
      { worktree: { setupCommands: [{ executable: "npm", passEnv: ["GOOD_NAME_2"] }] } },
      { worktree: { setupCommands: [{ executable: "npm", unknown: true }] } },
      { worktree: { prCheckout: "trusted-authors" } },
      { worktree: { prCheckout: "all" } },
      { worktree: { prCheckout: "everyone" } },
      { worktree: { prSetup: "never" } },
      { worktree: { prSetup: "trusted-authors" } },
      { worktree: { prSetup: "sometimes" } },
      { worktree: { trustedPrAuthors: ["app/dependabot"] } },
      { worktree: { trustedPrAuthors: [] } },
      { worktree: { trustedPrAuthors: [""] } },
      { security: { lifecycleMode: "strict" } },
      { security: { lifecycleMode: "off" } },
      { security: { lifecycleMode: "loose" } },
      { security: { prExceptionMode: "artifact" } },
      { security: { prExceptionMode: "flags" } },
      { security: { prExecutionMode: "isolated" } },
      { security: { prExecutionMode: "host" } },
      { security: { strictCommandPolicy: true } },
      { security: { readyApprovers: ["maintainer"] } },
      { security: { readyApprovers: [""] } },
      { isolation: { provider: "docker" } },
      { isolation: { provider: "podman" } },
      { isolation: { provider: "custom" } },
      { isolation: { provider: "none" } },
      { isolation: { provider: "docker", network: "host" } },
      { isolation: { provider: "docker", network: "none" } },
      { isolation: { network: "bridge" } },
      { isolation: { memory: "2g" } },
      { isolation: { memory: "lots" } },
      { isolation: { memory: "512m" } },
      { isolation: { pidsLimit: 256 } },
      { isolation: { pidsLimit: 0 } },
      { isolation: { timeoutSeconds: 1800 } },
      { isolation: { readOnlyRootfs: true } },
      { isolation: { pull: "missing" } },
      { isolation: { pull: "always" } },
      { isolation: { pull: "sometimes" } },
      {
        isolation: {
          customRunner: { executable: "company-sandbox", args: ["run", "{worktree}", "{command}"] },
        },
      },
      { isolation: { customRunner: { executable: "" } } },
      { risk: { label: "risk:high", paths: ["src/db"] } },
      { risk: { label: "factory:ready" } },
      { risk: { paths: [] } },
      { maintenance: { notesPath: "docs/factory.md" } },
      { maintenance: { notesPath: "/absolute.md" } },
      { review: { required: true, skill: "factory-review" } },
      { review: { skill: "unknown-skill" } },
      { maxRepairCycles: 3 },
      { maxRepairCycles: 0 },
      { maxRepairCycles: -1 },
      { maxRepairCycles: 100 },
      { maxRepairCycles: 1.5 },
      { projectDocs: ["docs/x.md"] },
      { projectDocs: ["../outside.md"] },
      { projectDocs: [] },
      { unknownTopLevel: true },
      { agents: { unknownNested: true } },
      { worktree: { unknownNested: true } },
      { security: { unknownNested: true } },
      { isolation: { unknownNested: true } },
    ]);
  });

  test("runtime-only semantic rules are exactly the documented divergence set", () => {
    // The JSON schema is an editor-time approximation; cross-field arithmetic and
    // rendered-output rules cannot be represented in draft 2020-12. Every input where
    // schema acceptance and runtime rejection intentionally diverge must be listed here
    // so any unintended boundary shift fails this test.
    const validate = validator();
    for (const rawInput of [
      // cross-field arithmetic: port ranges overlap / exceed 65535
      { ports: { primary: 4100, issueBase: 4100, prBase: 4301, modulo: 80 } },
      { ports: { primary: 3000, issueBase: 4101, prBase: 4105, modulo: 80 } },
      { ports: { primary: 3000, issueBase: 65500, prBase: 4301, modulo: 100 } },
      // valid per-field bounds that interact with default ranges
      { ports: { modulo: 1000 } },
      // cross-field: identical rendered worktree directory names
      { layout: { issueName: "{repo}-wt-{number}", prName: "{repo}-wt-{number}" } },
      // rendered-output portability: only knowable after token substitution
      { layout: { issueName: "wt-{number}." } },
      { layout: { issueName: "wt/x-{number}" } },
      // substring/semantic image rules
      { isolation: { provider: "docker", image: "bad..image" } },
      // control characters rejected as prompt-unsafe input
      { isolation: { provider: "docker", image: "img\u0007x" } },
    ]) {
      const input = withCurrentVersion(rawInput);
      expect(validate(input), `schema should accept ${JSON.stringify(input)}`).toBe(true);
      expect(runtimeAccepts(input), `runtime should reject ${JSON.stringify(input)}`).toBe(false);
    }
  });
});
