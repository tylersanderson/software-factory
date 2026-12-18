import { describe, expect, test } from "vitest";
import { AGENT_ADAPTERS } from "../../src/agents/adapters.js";
import { HOST_HOOK_CODECS } from "../../src/agents/hook-codecs.js";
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
});
