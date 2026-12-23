import type { Ajv2020 as Ajv2020Instance, Options as AjvOptions } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";
import { assertIsolationConfigured, containerRunArgs } from "../../src/core/isolation.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js").default as new (
  options?: AjvOptions,
) => Ajv2020Instance;

const packagedSchema = JSON.parse(
  readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
) as object;

function committedFactoryConfig(): unknown {
  return JSON.parse(readFileSync(path.resolve(".factory/config.json"), "utf8")) as unknown;
}

function packagedConfigValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile(packagedSchema);
}

describe("self-hosted factory security policy", () => {
  test("committed factory config allows only the human operator to approve readiness", () => {
    const config = validateConfig(committedFactoryConfig());
    expect(config.security.readyApprovers).toEqual(["tylersanderson"]);
  });

  test("generated operating contract reflects the configured readiness approver", () => {
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    expect(context).toContain("ready-actor provenance: `tylersanderson`");
    expect(context).not.toContain("ready-actor provenance: optional/not configured");
  });

  test("committed factory config selects validated digest-pinned Docker isolation", () => {
    const raw = committedFactoryConfig();
    const validate = packagedConfigValidator();
    expect(validate(raw), JSON.stringify(validate.errors)).toBe(true);
    const config = validateConfig(raw);
    expect(config.security.prExecutionMode).toBe("isolated");
    expect(config.isolation.provider).toBe("docker");
    expect(config.isolation.image).toMatch(/^node:22-bookworm@sha256:[0-9a-f]{64}$/);
    expect(config.isolation.network).toBe("none");
    expect(config.isolation.pull).toBe("missing");
    expect(config.verify.passEnv).toEqual([]);
    expect(config.maintenance.notesPath).toBe("docs/factory.md");
    expect(() => assertIsolationConfigured(config)).not.toThrow();

    const containerArgs = containerRunArgs(
      config.isolation,
      { command: config.verifyCommand, worktreeDir: "/repo/wt" },
      "factory-config-contract",
    );
    expect(containerArgs[containerArgs.indexOf("--network") + 1]).toBe("none");
    expect(containerArgs).toContain(config.isolation.image);
    expect(containerArgs).toContain(config.verifyCommand);
  });

  test("generated context and maintenance notes document the isolation policy", () => {
    const config = validateConfig(committedFactoryConfig());
    const context = readFileSync(path.resolve(".factory/context.md"), "utf8");
    expect(context).toContain("Isolation provider: `docker`; network: `none`");
    expect(context).toContain("Maintenance notes: `docs/factory.md`");

    const notes = readFileSync(path.resolve("docs/factory.md"), "utf8");
    for (const text of [
      config.isolation.image,
      "docker buildx imagetools inspect node:22-bookworm",
      "node dist/cli.js doctor",
      "node dist/cli.js pr verify",
      "execution.runner",
      "isolation.provider is none",
    ]) {
      expect(notes, `factory maintenance notes missing ${text}`).toContain(text);
    }
  });
});
