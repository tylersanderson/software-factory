import type { Ajv2020 as Ajv2020Instance, Options as AjvOptions } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { validateConfig, validateLocalConfigOverride } from "../../src/core/config.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js").default as new (
  options?: AjvOptions,
) => Ajv2020Instance;

const schema = JSON.parse(
  readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
) as object;
const localSchema = JSON.parse(
  readFileSync(path.resolve("assets/schema/factory-config.local.schema.json"), "utf8"),
) as object;

function validator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile(schema);
}

function localValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile(localSchema);
}

function withCurrentVersion(input: unknown): unknown {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    if (!("schemaVersion" in record)) return { schemaVersion: 1, ...record };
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
      schemaVersion: 1,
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
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
      isolation: {
        provider: "custom",
        network: "none",
        pull: "missing",
        readOnlyRootfs: true,
        memory: "2g",
        tmpfsSize: "512m",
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
      pathScopes: {
        "packages/app": {
          verifyCommand: { executable: "npm", args: ["--prefix", "packages/app", "run", "verify"] },
          setupCommands: [
            {
              executable: "npm",
              args: ["--prefix", "packages/app", "ci"],
              ifMissing: "packages/app/node_modules",
              timeoutSeconds: 600,
              passEnv: ["CI"],
            },
          ],
        },
        "packages/api": {
          verifyCommand: { shellCommand: "make -C packages/api verify" },
        },
      },
      runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
      projectDocs: [
        "AGENTS.md",
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
          cue: "Compact deterministic cue.",
        },
      ],
      verify: { timeoutSeconds: 900, passEnv: ["CI"] },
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

  test("schema descriptions state vendored runtime compatibility boundaries for additive config input", () => {
    const typedSchema = schema as {
      properties?: {
        schemaVersion?: { description?: string };
        projectDocs?: { description?: string };
        runtimeCompatibility?: { description?: string };
      };
    };
    expect(typedSchema.properties?.schemaVersion?.description).toContain("compatibility boundary");
    expect(typedSchema.properties?.projectDocs?.description).toContain("vendored hook runtimes");
    expect(typedSchema.properties?.projectDocs?.description).toContain("compatibility boundary");
    expect(typedSchema.properties?.runtimeCompatibility?.description).toContain("machine-readable");
  });

  test("rejects invalid trust, timeout, path, and topology scalar values", () => {
    for (const input of [
      { worktree: { prSetup: "sometimes" } },
      { worktree: { prCheckout: "everyone" } },
      { security: { lifecycleMode: "loose" } },
      { isolation: { provider: "docker", network: "host" } },
      { isolation: { memory: "lots" } },
      { isolation: { tmpfsSize: "lots" } },
      { verify: { timeoutSeconds: 0 } },
      { verify: { timeoutSeconds: 7201 } },
      { verify: { passEnv: ["1BAD"] } },
      { risk: { label: "factory:ready" } },
      { worktree: { setupCommands: [{ executable: "npm", timeoutSeconds: 0 }] } },
      {
        worktree: { setupCommands: [{ shellCommand: "make x", timeoutSeconds: 3601 }] },
      },
      { worktree: { copyFiles: [{ from: "../secret", to: ".env" }] } },
      { worktree: { copyFiles: [{ from: "C:/secret", to: ".env" }] } },
      { projectDocs: ["../outside.md"] },
      { maintenance: { notesPath: "/absolute.md" } },
      { pathScopes: [] },
      { pathScopes: { ".": { verifyCommand: { executable: "npm" } } } },
      { pathScopes: { "../outside": { verifyCommand: { executable: "npm" } } } },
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
      { pathScopes: { "packages/app": { setupCommands: [] } } },
      { pathScopes: { "packages/app": { verifyCommand: { executable: "npm" }, unknown: true } } },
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
      { schemaVersion: 1 },
      { $schema: "./config.schema.json" },
      { $schema: 42 },
      { $schema: true },
      { installMode: "linked" },
      { installMode: "vendored" },
      { installMode: "symlink" },
      { installMode: 123 },
      { installMode: true },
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
      { security: { prExecutionMode: "isolated" } },
      { security: { prExecutionMode: "host" } },
      { security: { strictCommandPolicy: true } },
      { security: { readyApprovers: ["maintainer"] } },
      { security: { readyApprovers: [""] } },
      { security: { approvedModels: ["claude-sonnet-4-5", "gpt-5.1"] } },
      { security: { approvedModels: [] } },
      { security: { approvedModels: [""] } },
      { security: { approvedModels: ["has space"] } },
      { security: { approvedModels: ["dup", "dup"] } },
      { security: { approvedModels: "gpt-5" } },
      { security: { extendedHooks: true } },
      { security: { extendedHooks: "yes" } },
      { runtimeCompatibility: { requiredFeatures: ["security-approved-models"] } },
      { runtimeCompatibility: { requiredFeatures: ["security-extended-hooks"] } },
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
      { isolation: { tmpfsSize: "256m" } },
      { isolation: { tmpfsSize: "1.5g" } },
      { isolation: { tmpfsSize: "lots" } },
      { verify: { timeoutSeconds: 1 } },
      { verify: { timeoutSeconds: 7200 } },
      { verify: { timeoutSeconds: 0 } },
      { verify: { timeoutSeconds: 7201 } },
      { verify: { timeoutSeconds: 1.5 } },
      { verify: { timeoutSeconds: "900" } },
      { verify: { passEnv: ["CI"] } },
      { verify: { passEnv: ["1BAD"] } },
      { verify: { passEnv: "CI" } },
      { verify: { unknownNested: true } },
      {
        pathScopes: {
          "packages/app": { verifyCommand: { executable: "npm", args: ["run", "verify"] } },
        },
      },
      {
        pathScopes: {
          "packages/app": { verifyCommand: { shellCommand: "npm run verify" } },
        },
      },
      {
        pathScopes: {
          "packages/app": {
            verifyCommand: { executable: "npm" },
            setupCommands: [{ executable: "npm", args: ["ci"] }],
          },
        },
      },
      { pathScopes: [] },
      { pathScopes: {} },
      { pathScopes: { "packages/app": { verifyCommand: "npm test" } } },
      { pathScopes: { "packages/app": { verifyCommand: { executable: "" } } } },
      { pathScopes: { "packages/app": { verifyCommand: { executable: "npm", args: "bad" } } } },
      { pathScopes: { "packages/app": { verifyCommand: { executable: "npm" }, unknown: true } } },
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
      {
        projectDocs: [
          {
            path: "docs/conditional.md",
            retrieval: "on-demand",
            trigger: "the documented condition occurs",
            cue: "Compact deterministic cue.",
          },
        ],
      },
      { projectDocs: [{ path: "docs/required.md", retrieval: "upfront" }] },
      { projectDocs: [{ path: "docs/conditional.md" }] },
      { projectDocs: [{ path: "docs/conditional.md", retrieval: "sometimes" }] },
      {
        projectDocs: [
          { path: "docs/conditional.md", retrieval: "on-demand", trigger: "condition" },
        ],
      },
      {
        projectDocs: [
          {
            path: "docs/conditional.md",
            retrieval: "on-demand",
            trigger: " ",
            cue: "cue",
          },
        ],
      },
      {
        projectDocs: [
          {
            path: "docs/conditional.md",
            retrieval: "on-demand",
            trigger: "line\nbreak",
            cue: "cue",
          },
        ],
      },
      {
        projectDocs: [
          {
            path: "docs/conditional.md",
            retrieval: "on-demand",
            trigger: "condition",
            cue: "x".repeat(501),
          },
        ],
      },
      {
        projectDocs: [{ path: "docs/conditional.md", retrieval: "on-demand", cue: "cue" }],
      },
      {
        projectDocs: [
          { path: "docs/required.md", retrieval: "upfront", trigger: "never", cue: "cue" },
        ],
      },
      {
        projectDocs: [
          {
            path: "docs/conditional.md",
            retrieval: "on-demand",
            trigger: "condition",
            cue: "cue",
            unknown: true,
          },
        ],
      },
      { projectDocs: [42] },
      { options: {} },
      { options: { improvementProposals: {} } },
      { options: { improvementProposals: { enabled: true } } },
      {
        options: {
          improvementProposals: {
            enabled: true,
            maxCandidates: 10,
            workflows: ["factory-run", "factory-review"],
            creationFlow: "spec",
            dedupeOpenIssues: false,
            defaultLabels: ["enhancement"],
            policyPath: "docs/policy.md",
          },
        },
      },
      { options: { improvementProposals: { enabled: "yes" } } },
      { options: { improvementProposals: { maxCandidates: 0 } } },
      { options: { improvementProposals: { maxCandidates: 11 } } },
      { options: { improvementProposals: { maxCandidates: 1.5 } } },
      { options: { improvementProposals: { workflows: ["not-a-skill"] } } },
      { options: { improvementProposals: { workflows: "factory-run" } } },
      {
        options: { improvementProposals: { workflows: ["factory-run", "factory-run"] } },
      },
      { options: { improvementProposals: { creationFlow: "auto" } } },
      { options: { improvementProposals: { dedupeOpenIssues: "yes" } } },
      { options: { improvementProposals: { defaultLabels: ["factory:draft"] } } },
      { options: { improvementProposals: { defaultLabels: ["bug", "bug"] } } },
      { options: { improvementProposals: { policyPath: "/abs/policy.md" } } },
      { options: { improvementProposals: { policyPath: "../outside.md" } } },
      { options: { improvementProposals: { unknown: true } } },
      { options: { improvementProposals: "yes" } },
      { options: { unknownOption: {} } },
      { options: [] },
      { runtimeCompatibility: { requiredFeatures: ["workflow-options"] } },
      {
        runtimeCompatibility: {
          requiredFeatures: ["project-docs-object-form", "workflow-options"],
        },
      },
      { runtimeCompatibility: "project-docs-object-form" },
      { runtimeCompatibility: { unknown: true } },
      { runtimeCompatibility: { requiredFeatures: "project-docs-object-form" } },
      { runtimeCompatibility: { requiredFeatures: ["future-additive-form"] } },
      { unknownTopLevel: true },
      { agents: { unknownNested: true } },
      { worktree: { unknownNested: true } },
      { security: { unknownNested: true } },
      { isolation: { unknownNested: true } },
    ]);
  });

  test("local override schema compiles and agrees with runtime validation on bounded inputs", () => {
    const validate = localValidator();
    expect(
      validate({ schemaVersion: 1, ports: { primary: 4100 }, provider: { fetch: false } }),
    ).toBe(true);
    const corpus = [
      {},
      { layout: { worktreeParent: "../wt" } },
      { layout: { worktreeParent: "/abs/path" } },
      { layout: { issueName: "issue-{number}-{repo}" } },
      { layout: { issueName: "missing-number" } },
      { layout: { prName: "pr-{number}-{repo}" } },
      { layout: { unknownNested: true } },
      { ports: { primary: 1 } },
      { ports: { primary: 0 } },
      { ports: { primary: 65536 } },
      { ports: { modulo: 1000 } },
      { ports: { modulo: 1001 } },
      { provider: { fetch: false } },
      { provider: { fetch: "no" } },
      { isolation: { provider: "docker" } },
      { isolation: { provider: "podman" } },
      { isolation: { provider: "custom" } },
      { isolation: { provider: "none" } },
      { security: { prExecutionMode: "host" } },
      { agents: { targets: ["devin"] } },
      { verifyCommand: "npm test" },
      { pathScopes: { "packages/app": { verifyCommand: { executable: "npm" } } } },
      { unknownTopLevel: true },
      { schemaVersion: 2 },
    ];
    const divergences: string[] = [];
    for (const rawInput of corpus) {
      const input = withCurrentVersion(rawInput);
      const schemaResult = validate(input);
      let runtimeResult: boolean;
      try {
        validateLocalConfigOverride(input);
        runtimeResult = true;
      } catch {
        runtimeResult = false;
      }
      if (schemaResult !== runtimeResult) {
        divergences.push(
          `${JSON.stringify(input)}: schema=${schemaResult} runtime=${runtimeResult}`,
        );
      }
    }
    expect(divergences, `local schema/runtime divergences:\n${divergences.join("\n")}`).toEqual([]);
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
      // object keys that collide only after documented runtime normalization
      {
        pathScopes: {
          "packages/app": { verifyCommand: { executable: "npm" } },
          "packages\\app": { verifyCommand: { executable: "npm" } },
        },
      },
      {
        pathScopes: {
          "packages/app": { verifyCommand: { executable: "npm" } },
          "Packages/app": { verifyCommand: { executable: "npm" } },
        },
      },
    ]) {
      const input = withCurrentVersion(rawInput);
      expect(validate(input), `schema should accept ${JSON.stringify(input)}`).toBe(true);
      expect(runtimeAccepts(input), `runtime should reject ${JSON.stringify(input)}`).toBe(false);
    }
  });
});
