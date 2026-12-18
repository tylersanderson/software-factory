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

function expectInvalid(input: unknown): void {
  const validate = validator();
  expect(validate(input), JSON.stringify(validate.errors)).toBe(false);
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
      { schemaVersion: 1 },
      { schemaVersion: 2 },
      { schemaVersion: 3 },
      { schemaVersion: 4 },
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
});
