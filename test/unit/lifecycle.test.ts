import { describe, expect, test } from "vitest";
import {
  inspectIssueLifecycle,
  type IssueMetadata,
  type LabelEvent,
} from "../../src/core/lifecycle.js";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

const issue = (labels: string[]): IssueMetadata => ({ number: 42, title: "example", labels });
const readyEvent = (actor = "human", createdAt = "2026-01-01T00:00:00Z"): LabelEvent => ({
  event: "labeled",
  label: "factory:ready",
  actorLogin: actor,
  createdAt,
});

describe("issue lifecycle inspection", () => {
  test("requires exactly one lifecycle label and a recorded ready event", () => {
    const config = validateConfig({});
    const valid = inspectIssueLifecycle(config, issue(["factory:ready"]), [readyEvent()]);
    expect(valid.validLifecycleState).toBe(true);
    expect(valid.implementationAllowed).toBe(true);
    expect(valid.readyActor).toBe("human");

    for (const labels of [
      [],
      ["factory:draft"],
      ["factory:in-review"],
      ["factory:ready", "factory:draft"],
    ]) {
      const result = inspectIssueLifecycle(config, issue(labels), [readyEvent()]);
      expect(result.implementationAllowed, labels.join(",")).toBe(false);
    }
    expect(inspectIssueLifecycle(config, issue(["factory:ready"]), []).implementationAllowed).toBe(
      false,
    );
  });

  test("reports editedAfterReady as an advisory signal that never blocks implementation", () => {
    const config = validateConfig({});
    const edited: IssueMetadata = {
      number: 42,
      title: "example",
      labels: ["factory:ready"],
      updatedAt: "2026-01-02T00:00:00Z",
    };
    const result = inspectIssueLifecycle(config, edited, [
      readyEvent("human", "2026-01-01T00:00:00Z"),
    ]);
    expect(result.editedAfterReady).toBe(true);
    expect(result.implementationAllowed).toBe(true);

    const fresh: IssueMetadata = {
      number: 42,
      title: "example",
      labels: ["factory:ready"],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    expect(
      inspectIssueLifecycle(config, fresh, [readyEvent("human", "2026-01-02T00:00:00Z")])
        .editedAfterReady,
    ).toBeUndefined();
    expect(
      inspectIssueLifecycle(config, issue(["factory:ready"]), [readyEvent()]).editedAfterReady,
    ).toBeUndefined();
  });

  test("permits in-progress implementation when ready provenance exists", () => {
    const result = inspectIssueLifecycle(validateConfig({}), issue(["factory:in-progress"]), [
      readyEvent(),
    ]);
    expect(result.implementationAllowed).toBe(true);
  });

  test("uses the latest ready labeling event when actor provenance is configured", () => {
    const config = validateConfig({ security: { readyApprovers: ["HUMAN"] } });
    const events = [
      readyEvent("agent", "2026-01-01T00:00:00Z"),
      readyEvent("human", "2026-01-02T00:00:00Z"),
    ];
    expect(
      inspectIssueLifecycle(config, issue(["factory:ready"]), events).implementationAllowed,
    ).toBe(true);
    const reversed = [
      readyEvent("human", "2026-01-01T00:00:00Z"),
      readyEvent("agent", "2026-01-02T00:00:00Z"),
    ];
    const denied = inspectIssueLifecycle(config, issue(["factory:ready"]), reversed);
    expect(denied.implementationAllowed).toBe(false);
    expect(denied.problems.join("\n")).toContain("not in security.readyApprovers");
  });

  test("empty readyApprovers makes actor optional but does not remove the ready-event requirement", () => {
    const result = inspectIssueLifecycle(
      validateConfig({ security: { readyApprovers: [] } }),
      issue(["factory:ready"]),
      [{ event: "labeled", label: "factory:ready" }],
    );
    expect(result.implementationAllowed).toBe(true);
    expect(result.readyActorTrusted).toBeUndefined();
  });

  test("missing actor provenance fails when approvers are configured", () => {
    const result = inspectIssueLifecycle(
      validateConfig({ security: { readyApprovers: ["human"] } }),
      issue(["factory:ready"]),
      [{ event: "labeled", label: "factory:ready" }],
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.problems.join("\n")).toContain("no actor provenance");
  });
  test("incomplete event history fails closed even when a ready event is visible", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      true,
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.problems.join("\n")).toContain("event history is incomplete");
  });

  test("valid structured acceptance criteria expose ids without changing lifecycle eligibility", () => {
    const body = [
      "## Acceptance criteria",
      "",
      "```factory-acceptance-criteria",
      '[{"id":"ac-1","criterion":"The behavior is implemented.","verification":"test:unit"}]',
      "```",
    ].join("\n");
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body },
      [readyEvent()],
    );
    expect(result.acceptanceCriteria).toEqual({ state: "valid", ids: ["ac-1"] });
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });

  test("malformed structured acceptance criteria warn without blocking implementation", () => {
    const body = [
      "## Acceptance criteria",
      "",
      "```factory-acceptance-criteria",
      "not json",
      "```",
    ].join("\n");
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body },
      [readyEvent()],
    );
    expect(result.acceptanceCriteria?.state).toBe("invalid");
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });

  test("an issue body without a structured block remains lifecycle-clean", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body: "Prose acceptance criteria remain supported." },
      [readyEvent()],
    );
    expect(result.acceptanceCriteria).toEqual({ state: "absent" });
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });
});
