import { describe, expect, test } from "vitest";
import { validateConfig } from "../../src/core/config.js";
import { validateHandoff, validateWorkflowDocument } from "../../src/core/workflow.js";

const config = validateConfig({ schemaVersion: 1 });
const approvedConfig = validateConfig({
  schemaVersion: 1,
  security: { approvedModels: ["gpt-5"] },
});

function validStep(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "build", type: "guard", command: ["node", "guard.js"], ...overrides };
}

function problemsOf(input: unknown, cfg = config): string[] {
  return validateWorkflowDocument(input, cfg).problems;
}

describe("validateWorkflowDocument", () => {
  test("accepts a minimal valid workflow", () => {
    const result = validateWorkflowDocument({ schemaVersion: 1, steps: [validStep()] }, config);
    expect(result.problems).toEqual([]);
    expect(result.workflow?.steps[0]?.id).toBe("build");
  });

  test("rejects non-object input, wrong schemaVersion, and empty steps", () => {
    expect(problemsOf("nope")).toContain("workflow document must be a JSON object");
    expect(problemsOf({ schemaVersion: 2, steps: [validStep()] })).toContain(
      "schemaVersion must be 1",
    );
    expect(problemsOf({ schemaVersion: 1, steps: [] })).toContain(
      "steps must be a non-empty array",
    );
    expect(problemsOf({ schemaVersion: 1, steps: [validStep()], extra: 1 })).toContain(
      "unknown field extra",
    );
  });

  test("rejects duplicate step ids", () => {
    expect(problemsOf({ schemaVersion: 1, steps: [validStep(), validStep()] })).toContain(
      'duplicate step id "build"',
    );
  });

  test("rejects missing, empty, and non-array argv commands", () => {
    for (const command of [undefined, [], "npm test", ["node", ""], [42]]) {
      const step = command === undefined ? { id: "a", type: "guard" } : validStep({ command });
      expect(problemsOf({ schemaVersion: 1, steps: [step] })).toEqual(
        expect.arrayContaining([expect.stringContaining("command")]),
      );
    }
  });

  test("rejects transitions to unknown steps", () => {
    const problems = problemsOf({
      schemaVersion: 1,
      steps: [validStep({ onSuccess: "ghost", onFail: "also-ghost" })],
    });
    expect(problems).toContain('step "build": onSuccess targets unknown step "ghost"');
    expect(problems).toContain('step "build": onFail targets unknown step "also-ghost"');
  });

  test("forbids onFail routing to a human step", () => {
    const problems = problemsOf({
      schemaVersion: 1,
      steps: [validStep({ onFail: "decide" }), { id: "decide", type: "human" }],
    });
    expect(problems).toContain('step "build": onFail must not route to a human step');
  });

  test("forbids emitsSentinel on non-guard steps", () => {
    expect(
      problemsOf({
        schemaVersion: 1,
        steps: [validStep({ id: "a", type: "agent", emitsSentinel: true })],
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("emitsSentinel")]));
    expect(
      problemsOf({
        schemaVersion: 1,
        steps: [{ id: "h", type: "human", emitsSentinel: true }],
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("emitsSentinel")]));
  });

  test("requiresSentinel must target a guard step that emits a sentinel", () => {
    const problems = problemsOf({
      schemaVersion: 1,
      steps: [
        validStep({ requiresSentinel: "gate" }),
        validStep({ id: "gate", emitsSentinel: true }),
        validStep({ id: "lazy-gate" }),
      ],
    });
    const second = problemsOf({
      schemaVersion: 1,
      steps: [validStep({ requiresSentinel: "lazy-gate" }), validStep({ id: "lazy-gate" })],
    });
    expect(problems).toEqual([]);
    expect(second).toContain(
      'step "build": requiresSentinel target "lazy-gate" does not emitsSentinel',
    );
    expect(
      problemsOf({
        schemaVersion: 1,
        steps: [validStep({ requiresSentinel: "h" }), { id: "h", type: "human" }],
      }),
    ).toContain('step "build": requiresSentinel targets non-guard step "h"');
  });

  test("validates agent models against security.approvedModels", () => {
    const agent = validStep({ id: "impl", type: "agent" });
    expect(problemsOf({ schemaVersion: 1, steps: [agent] }, approvedConfig)).toEqual(
      expect.arrayContaining([expect.stringContaining("approvedModels")]),
    );
    expect(
      problemsOf(
        { schemaVersion: 1, steps: [validStep({ id: "impl", type: "agent", model: "other" })] },
        approvedConfig,
      ),
    ).toEqual(expect.arrayContaining([expect.stringContaining("approvedModels")]));
    expect(
      problemsOf(
        { schemaVersion: 1, steps: [validStep({ id: "impl", type: "agent", model: "gpt-5" })] },
        approvedConfig,
      ),
    ).toEqual([]);
    expect(
      problemsOf(
        { schemaVersion: 1, steps: [validStep({ id: "g", type: "guard", model: "gpt-5" })] },
        approvedConfig,
      ),
    ).toEqual(expect.arrayContaining([expect.stringContaining("model is only permitted")]));
  });

  test("rejects malformed step shapes and bounded scalars", () => {
    expect(problemsOf({ schemaVersion: 1, steps: ["x"] })).toContain(
      "steps[0]: step must be an object",
    );
    expect(problemsOf({ schemaVersion: 1, steps: [{ id: "Bad ID", type: "guard" }] })).toContain(
      "steps[0]: step id must be 1-200 lowercase characters: letters, digits, . _ -",
    );
    expect(problemsOf({ schemaVersion: 1, steps: [validStep({ type: "robot" })] })).toContain(
      'step "build": type must be agent, guard, or human',
    );
    expect(problemsOf({ schemaVersion: 1, steps: [validStep({ maxReruns: 4 })] })).toContain(
      'step "build": maxReruns must be at most 3',
    );
    expect(problemsOf({ schemaVersion: 1, steps: [validStep({ maxReruns: 1.5 })] })).toContain(
      'step "build": maxReruns must be a non-negative integer',
    );
    expect(
      problemsOf({ schemaVersion: 1, steps: [validStep({ permissions: "write" })] }),
    ).toContain('step "build": permissions must be "read-only"');
    expect(problemsOf({ schemaVersion: 1, steps: [validStep({ weird: true })] })).toContain(
      'step "build": unknown field weird',
    );
    expect(
      problemsOf({
        schemaVersion: 1,
        steps: [{ id: "h", type: "human", command: ["x"], onSuccess: "y" }],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("command is not permitted on human steps"),
        expect.stringContaining("onSuccess is not permitted on human steps"),
      ]),
    );
  });

  test("rejects malformed handoffSchema values", () => {
    for (const handoffSchema of [
      "x",
      { type: "funky" },
      { required: "name" },
      { properties: { a: 1 } },
      { additionalProperties: "no" },
      { items: "x" },
    ]) {
      expect(problemsOf({ schemaVersion: 1, steps: [validStep({ handoffSchema })] })).toEqual(
        expect.arrayContaining([expect.stringContaining("handoffSchema")]),
      );
    }
    expect(
      problemsOf({
        schemaVersion: 1,
        steps: [validStep({ handoffSchema: { type: "object", required: ["status"] } })],
      }),
    ).toEqual([]);
  });
});

describe("validateHandoff", () => {
  const schema = {
    type: "object",
    required: ["status"],
    properties: {
      status: { type: "string", enum: ["ok", "failed"] },
      count: { type: "integer" },
      usage: {
        type: "object",
        properties: { inputTokens: { type: "number" } },
      },
      tags: { type: "array", items: { type: "string" } },
    },
    additionalProperties: false,
  };

  test("accepts conforming documents", () => {
    expect(
      validateHandoff(schema, {
        status: "ok",
        count: 3,
        usage: { inputTokens: 10, extra: true },
        tags: ["a"],
      }),
    ).toBe(true);
  });

  test("rejects wrong types, missing required keys, bad enums, and additional properties", () => {
    for (const doc of [
      [],
      { status: "weird" },
      { count: 1 },
      { status: "ok", count: 1.5 },
      { status: "ok", usage: { inputTokens: "many" } },
      { status: "ok", tags: ["a", 2] },
      { status: "ok", unknown: 1 },
      { status: "ok", usage: "x" },
    ]) {
      expect(validateHandoff(schema, doc), JSON.stringify(doc)).toBe(false);
    }
  });
});
