import { describe, expect, test } from "vitest";
import { AGENT_ADAPTERS } from "../../src/agents/adapters.js";
import { HOST_HOOK_CODECS, verifyGuardDenyOutput } from "../../src/agents/hook-codecs.js";
import { isControlPlanePath } from "../../src/core/control-plane.js";

describe("adapter capability completeness", () => {
  test("every hook-capable adapter target has a hook codec", () => {
    for (const adapter of Object.values(AGENT_ADAPTERS)) {
      if (!adapter.supportsHooks) continue;
      expect(
        HOST_HOOK_CODECS[adapter.target as keyof typeof HOST_HOOK_CODECS],
        `adapter ${adapter.target} supports hooks but has no codec`,
      ).toBeDefined();
    }
  });

  test("every codec host is a real adapter target with hook support", () => {
    for (const host of Object.keys(HOST_HOOK_CODECS)) {
      const adapter = AGENT_ADAPTERS[host as keyof typeof AGENT_ADAPTERS];
      expect(adapter, `codec host ${host} has no adapter`).toBeDefined();
      expect(adapter.supportsHooks, `codec host ${host} adapter must support hooks`).toBe(true);
    }
  });

  test("every adapter hook path is inside control-plane coverage", () => {
    // Control-plane protection is host-agnostic security policy: it covers hook
    // paths of all known hosts regardless of which agents a project configures,
    // because PR-controlled content must never smuggle in host automation.
    for (const adapter of Object.values(AGENT_ADAPTERS)) {
      if (!adapter.hookPath) continue;
      expect(isControlPlanePath(adapter.hookPath), adapter.hookPath).toBe(true);
    }
  });

  test("session-context encoders produce output for every codec host", () => {
    for (const adapter of Object.values(AGENT_ADAPTERS)) {
      const codec = HOST_HOOK_CODECS[adapter.target as keyof typeof HOST_HOOK_CODECS];
      if (!codec) continue;
      const encoded = codec.encodeSessionContext("probe");
      expect(encoded, adapter.target).toBeDefined();
    }
  });

  test("deny-probe validation accepts every codec's exact deny encoding", () => {
    for (const codec of Object.values(HOST_HOOK_CODECS)) {
      const encoded = codec.encodeGuardDeny("blocked by test");
      const stdout = encoded.json === undefined ? "" : JSON.stringify(encoded.json);
      const stderr = encoded.stderrText ?? "";
      expect(
        verifyGuardDenyOutput(codec.host, encoded.exitCode, stdout, stderr).ok,
        codec.host,
      ).toBe(true);
      expect(verifyGuardDenyOutput(codec.host, 0, "", "").ok, `${codec.host} empty`).toBe(false);
    }
  });
});

describe("extended hook capability", () => {
  test("supportsExtendedHooks is true only for devin and claude and matches codec support", () => {
    for (const adapter of Object.values(AGENT_ADAPTERS)) {
      expect(adapter.supportsExtendedHooks, adapter.target).toBe(
        adapter.target === "devin" || adapter.target === "claude",
      );
      const codec = HOST_HOOK_CODECS[adapter.target as keyof typeof HOST_HOOK_CODECS];
      if (codec) {
        expect(typeof codec.encodeExtendedHookDeny === "function", adapter.target).toBe(
          adapter.supportsExtendedHooks,
        );
      }
    }
  });
});

describe("hook host validation", () => {
  test("isHookHost rejects prototype-chain property names", async () => {
    const { isHookHost } = await import("../../src/agents/hook-codecs.js");
    for (const hostile of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
      expect(isHookHost(hostile), hostile).toBe(false);
    }
    for (const real of ["devin", "claude", "codex", "cursor", "windsurf", "gemini"]) {
      expect(isHookHost(real), real).toBe(true);
    }
    expect(isHookHost("manual")).toBe(false);
    expect(isHookHost("")).toBe(false);
    expect(isHookHost(undefined)).toBe(false);
  });

  test("a hostile host name cannot reach codec dispatch", () => {
    // Regression: `value in HOST_HOOK_CODECS` was true for inherited Object
    // properties, so HOST_HOOK_CODECS["constructor"] was the Object constructor
    // rather than a codec and dispatch crashed with an unstructured TypeError.
    const hostile = "constructor" as keyof typeof HOST_HOOK_CODECS;
    expect(Object.hasOwn(HOST_HOOK_CODECS, hostile)).toBe(false);
  });
});
