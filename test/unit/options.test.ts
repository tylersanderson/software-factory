import { describe, expect, test } from "vitest";
import {
  DEFAULT_OPTIONS,
  IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH,
  improvementProposalsPolicyPath,
  validateOptions,
  workflowOptionSummaryLines,
} from "../../src/core/options.js";
import { FACTORY_SKILLS } from "../../src/core/skills.js";
import {
  validateConfig as validateConfigRaw,
  validateLocalConfigOverride,
} from "../../src/core/config.js";
import { buildSessionContext } from "../../src/core/session-context.js";
import {
  buildProjectContextSections,
  isProjectContextSectionId,
  renderProjectContext,
} from "../../src/sync/context.js";

function validateConfig(input: Record<string, unknown>) {
  return validateConfigRaw({ schemaVersion: 1, ...input });
}

function errorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the call to throw");
}

function expectConfigError(input: Record<string, unknown>, fragment: string): void {
  expect(errorMessage(() => validateConfig(input))).toContain(fragment);
}

describe("workflow options registry", () => {
  test("omitting options yields fully disabled defaults", () => {
    const config = validateConfig({});
    expect(config.options).toEqual(DEFAULT_OPTIONS);
    expect(config.options.improvementProposals).toEqual({
      enabled: false,
      maxCandidates: 3,
      workflows: [...FACTORY_SKILLS],
      creationFlow: "draft",
      dedupeOpenIssues: true,
      defaultLabels: [],
    });
  });

  test("empty options object and empty improvementProposals object keep defaults", () => {
    expect(validateConfig({ options: {} }).options).toEqual(DEFAULT_OPTIONS);
    expect(validateConfig({ options: { improvementProposals: {} } }).options).toEqual(
      DEFAULT_OPTIONS,
    );
  });

  test("unknown option keys fail closed", () => {
    expectConfigError({ options: { nope: { enabled: true } } }, "unknown workflow option");
    expectConfigError({ options: "enabled" }, "options must be an object");
    expectConfigError(
      { options: { improvementProposals: "yes" } },
      "options.improvementProposals must be an object",
    );
    expectConfigError(
      { options: { improvementProposals: { unknownField: true } } },
      "unknown config field: options.improvementProposals.unknownField",
    );
  });

  test("improvementProposals accepts a complete valid configuration", () => {
    const config = validateConfig({
      options: {
        improvementProposals: {
          enabled: true,
          maxCandidates: 5,
          workflows: ["factory-run", "factory-review"],
          creationFlow: "spec",
          dedupeOpenIssues: false,
          defaultLabels: ["enhancement", "documentation"],
          policyPath: "docs/custom-policy.md",
        },
      },
    });
    expect(config.options.improvementProposals).toEqual({
      enabled: true,
      maxCandidates: 5,
      workflows: ["factory-run", "factory-review"],
      creationFlow: "spec",
      dedupeOpenIssues: false,
      defaultLabels: ["enhancement", "documentation"],
      policyPath: "docs/custom-policy.md",
    });
  });

  test("improvementProposals validation enforces bounds, enums, and label safety", () => {
    for (const bad of [
      { enabled: "yes" },
      { maxCandidates: 0 },
      { maxCandidates: 11 },
      { maxCandidates: 1.5 },
      { maxCandidates: "3" },
      { workflows: "factory-run" },
      { workflows: ["not-a-skill"] },
      { workflows: ["factory-run", "factory-run"] },
      { creationFlow: "auto" },
      { dedupeOpenIssues: "yes" },
      { defaultLabels: "bug" },
      { defaultLabels: ["factory:draft"] },
      { defaultLabels: ["Factory:Ready"] },
      { defaultLabels: ["bug", "factory:needs-human"] },
      { policyPath: 42 },
      { policyPath: "/abs/policy.md" },
      { policyPath: "../outside.md" },
      { policyPath: "a/../b.md" },
      { policyPath: "C:/policy.md" },
    ]) {
      expect(errorMessage(() => validateOptions({ improvementProposals: bad }))).toContain(
        "options.improvementProposals",
      );
    }
  });

  test("enabled option keeps lifecycle-label rejection and skill-name validation", () => {
    expect(() =>
      validateOptions({ improvementProposals: { enabled: true, workflows: [] } }),
    ).not.toThrow();
    expect(
      validateOptions({ improvementProposals: { enabled: true, workflows: [] } })
        .improvementProposals.workflows,
    ).toEqual([]);
  });

  test("config.local.json cannot override options", () => {
    expect(() =>
      validateLocalConfigOverride({ schemaVersion: 1, options: { improvementProposals: {} } }),
    ).toThrowError(/unknown config field: local config\.options/);
  });

  test("policy path resolves the packaged default unless configured", () => {
    expect(improvementProposalsPolicyPath(DEFAULT_OPTIONS.improvementProposals)).toBe(
      IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH,
    );
    expect(
      improvementProposalsPolicyPath({
        ...DEFAULT_OPTIONS.improvementProposals,
        policyPath: "docs/policy.md",
      }),
    ).toBe("docs/policy.md");
  });
});

describe("workflow-options runtime compatibility and observability", () => {
  test("runtimeCompatibility accepts the workflow-options feature", () => {
    expect(() =>
      validateConfig({ runtimeCompatibility: { requiredFeatures: ["workflow-options"] } }),
    ).not.toThrow();
  });

  test("summary lines stay quiet when disabled and descriptive when enabled", () => {
    expect(workflowOptionSummaryLines(DEFAULT_OPTIONS)).toEqual([
      "options.improvementProposals: disabled",
    ]);
    const enabled = validateConfig({
      options: { improvementProposals: { enabled: true, maxCandidates: 2 } },
    }).options;
    const [line] = workflowOptionSummaryLines(enabled);
    expect(line).toContain("options.improvementProposals: enabled");
    expect(line).toContain("maxCandidates 2");
    expect(line).toContain(IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH);
  });

  test("workflow-options is a registered context section and renders option posture", () => {
    expect(isProjectContextSectionId("workflow-options")).toBe(true);
    const disabled = buildProjectContextSections(validateConfig({}));
    expect(disabled["workflow-options"].lines.join("\n")).toContain(
      "options.improvementProposals: disabled",
    );
    const enabled = buildProjectContextSections(
      validateConfig({ options: { improvementProposals: { enabled: true } } }),
    );
    expect(enabled["workflow-options"].lines.join("\n")).toContain(
      "options.improvementProposals: enabled",
    );
    const markdown = renderProjectContext(
      validateConfig({ options: { improvementProposals: { enabled: true } } }),
    );
    expect(markdown).toContain("## Workflow options");
  });

  test("SessionStart reminds about enabled options only", () => {
    const base = buildSessionContext({ config: validateConfig({}) });
    expect(base).not.toContain("improvementProposals is enabled");
    const enabled = buildSessionContext({
      config: validateConfig({
        options: {
          improvementProposals: { enabled: true, maxCandidates: 2, creationFlow: "spec" },
        },
      }),
    });
    expect(enabled).toContain("options.improvementProposals is enabled");
    expect(enabled).toContain("up to 2 non-blocking improvement candidate(s)");
    expect(enabled).toContain("creationFlow: spec");
    expect(enabled).toContain(IMPROVEMENT_PROPOSALS_DEFAULT_POLICY_PATH);
  });
});
