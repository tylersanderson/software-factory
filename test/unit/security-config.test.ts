import { describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 4, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

describe("security and isolation configuration", () => {
  test("secure defaults are strict, artifact-based, isolated, and fail closed without a provider", () => {
    const config = validateConfig({});
    expect(config.security).toEqual({
      lifecycleMode: "strict",
      readyApprovers: [],
      prExceptionMode: "artifact",
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    });
    expect(config.isolation.provider).toBe("none");
    expect(config.isolation.network).toBe("none");
    expect(config.isolation.pull).toBe("missing");
    expect(config.isolation.readOnlyRootfs).toBe(true);
  });

  test("accepts exact ready approvers and rejects malformed or duplicate logins", () => {
    expect(
      validateConfig({ security: { readyApprovers: ["human", "human-user", "a"] } }).security
        .readyApprovers,
    ).toEqual(["human", "human-user", "a"]);
    for (const login of ["-bad", "bad-", "bad login", "bad/login", ""]) {
      expect(() => validateConfig({ security: { readyApprovers: [login] } }), login).toThrow(
        /readyApprovers/,
      );
    }
    expect(() => validateConfig({ security: { readyApprovers: ["Human", "human"] } })).toThrow(
      /duplicate/,
    );
  });

  test("rejects unknown security keys, control characters, and invalid enum values", () => {
    expect(() => validateConfig({ security: { unexpected: true } })).toThrow(
      /unknown config field: security\.unexpected/,
    );
    expect(() => validateConfig({ security: { lifecycleMode: "loose" } })).toThrow(
      /security\.lifecycleMode/,
    );
    expect(() => validateConfig({ security: { prExceptionMode: "flags" } })).toThrow(
      /security\.prExceptionMode/,
    );
    expect(() => validateConfig({ security: { prExecutionMode: "sometimes" } })).toThrow(
      /security\.prExecutionMode/,
    );
    expect(() => validateConfig({ security: { readyApprovers: ["bad\nlogin"] } })).toThrow(
      /control characters/,
    );
  });

  test("requires explicit trusted images for container providers", () => {
    for (const provider of ["docker", "podman"] as const) {
      expect(() => validateConfig({ isolation: { provider } })).toThrow(/isolation\.image/);
      const config = validateConfig({ isolation: { provider, image: "node:22-bookworm-slim" } });
      expect(config.isolation.provider).toBe(provider);
      expect(config.isolation.image).toBe("node:22-bookworm-slim");
    }
    for (const image of ["", "bad image", "--privileged", "bad..image"]) {
      expect(() => validateConfig({ isolation: { provider: "docker", image } }), image).toThrow(
        /isolation\.image/,
      );
    }
  });

  test("validates container resource and network shapes", () => {
    expect(() =>
      validateConfig({ isolation: { provider: "docker", image: "node:22", network: "host" } }),
    ).toThrow(/isolation\.network/);
    expect(() =>
      validateConfig({ isolation: { provider: "docker", image: "node:22", memory: "lots" } }),
    ).toThrow(/isolation\.memory/);
    expect(() =>
      validateConfig({ isolation: { provider: "docker", image: "node:22", pidsLimit: 1 } }),
    ).toThrow(/isolation\.pidsLimit/);
    expect(() =>
      validateConfig({ isolation: { provider: "docker", image: "node:22", timeoutSeconds: 0 } }),
    ).toThrow(/isolation\.timeoutSeconds/);
  });

  test("requires complete custom-runner placeholders only in custom mode", () => {
    expect(() => validateConfig({ isolation: { provider: "custom" } })).toThrow(
      /customRunner\.executable/,
    );
    expect(() =>
      validateConfig({
        isolation: {
          provider: "custom",
          customRunner: { executable: "sandbox", args: ["{worktree}"] },
        },
      }),
    ).toThrow(/\{command\}/);
    expect(() =>
      validateConfig({
        isolation: {
          provider: "custom",
          customRunner: { executable: "sandbox", args: ["{work", "tree}", "{command}"] },
        },
      }),
    ).toThrow(/\{worktree\}/);
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: "sandbox",
          args: ["run", "--root", "{worktree}", "--", "{command}"],
        },
      },
    });
    expect(config.isolation.customRunner.args).toContain("{command}");
    expect(() =>
      validateConfig({
        isolation: {
          provider: "none",
          customRunner: { executable: "sandbox", args: ["{worktree}", "{command}"] },
        },
      }),
    ).not.toThrow();
  });
});
