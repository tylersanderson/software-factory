import { describe, expect, test } from "vitest";
import { buildSessionContext } from "../../src/core/session-context.js";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

describe("buildSessionContext", () => {
  test("warns in primary checkout on base branch", () => {
    const output = buildSessionContext({
      branch: "main",
      isLinkedWorktree: false,
      projectDir: "/repo",
    });
    expect(output).toContain("primary worktree");
    expect(output).toContain("Currently on branch 'main'");
  });

  test("warns for shared non-base primary checkout", () => {
    const output = buildSessionContext({
      branch: "feat/x",
      isLinkedWorktree: false,
      projectDir: "/repo",
    });
    expect(output).toContain("parallel sessions share this directory");
  });

  test("includes copy remediation for configured missing files", () => {
    const config = validateConfig({
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const output = buildSessionContext({
      branch: "feat/x",
      isLinkedWorktree: true,
      projectDir: "/repo-wt-1",
      missingFiles: [".env.local"],
      config,
    });
    expect(output).toContain("copy the template from `.env.example` to `.env.local`");
  });
});
