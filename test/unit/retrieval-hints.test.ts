import { describe, expect, test } from "vitest";
import { inspectRetrievalHintsContract } from "../../src/core/retrieval-hints.js";

const block = (json: string) => `Text\n\n\`\`\`factory-retrieval-hints\n${json}\n\`\`\`\n`;

const valid = JSON.stringify({
  affectedPaths: ["src/core/example.ts"],
  testPaths: ["test/unit/example.test.ts"],
  maxContextFiles: 8,
  maxContextTokens: 12000,
});

describe("inspectRetrievalHintsContract", () => {
  test("reports absent without a block", () => {
    expect(inspectRetrievalHintsContract("no hints")).toEqual({ state: "absent" });
    expect(inspectRetrievalHintsContract(undefined)).toEqual({ state: "absent" });
  });

  test("accepts a fully bounded block", () => {
    expect(inspectRetrievalHintsContract(block(valid))).toEqual({ state: "valid" });
  });

  test("accepts a block with only path lists", () => {
    expect(
      inspectRetrievalHintsContract(block(JSON.stringify({ affectedPaths: ["src/a.ts"] }))),
    ).toEqual({ state: "valid" });
  });

  test("rejects multiple top-level blocks", () => {
    const result = inspectRetrievalHintsContract(block(valid) + block(valid));
    expect(result.state).toBe("invalid");
    if (result.state !== "invalid") return;
    expect(result.findings.join("\n")).toContain("at most once");
  });

  test("rejects an unclosed block", () => {
    const result = inspectRetrievalHintsContract("```factory-retrieval-hints\n{}");
    expect(result.state).toBe("invalid");
  });

  test("rejects non-JSON and non-object content", () => {
    expect(inspectRetrievalHintsContract(block("{nope")).state).toBe("invalid");
    expect(inspectRetrievalHintsContract(block("[]")).state).toBe("invalid");
  });

  test("rejects unsupported fields", () => {
    const result = inspectRetrievalHintsContract(block(JSON.stringify({ nope: 1 })));
    expect(result.state).toBe("invalid");
    if (result.state !== "invalid") return;
    expect(result.findings.join("\n")).toContain("unsupported fields");
  });

  test("enforces at most 12 entries per path list", () => {
    const affectedPaths = Array.from({ length: 13 }, (_, index) => `src/${index}.ts`);
    const result = inspectRetrievalHintsContract(block(JSON.stringify({ affectedPaths })));
    expect(result.state).toBe("invalid");
    if (result.state !== "invalid") return;
    expect(result.findings.join("\n")).toContain("more than 12");
  });

  test("enforces the 200-character path bound", () => {
    const result = inspectRetrievalHintsContract(
      block(JSON.stringify({ affectedPaths: [`src/${"a".repeat(200)}.ts`] })),
    );
    expect(result.state).toBe("invalid");
    if (result.state !== "invalid") return;
    expect(result.findings.join("\n")).toContain("200 characters");
  });

  test("rejects invalid path entries", () => {
    const result = inspectRetrievalHintsContract(
      block(JSON.stringify({ testPaths: ["../escape.ts", 42] })),
    );
    expect(result.state).toBe("invalid");
    if (result.state !== "invalid") return;
    expect(result.findings.join("\n")).toContain("invalid repository-relative path");
    expect(result.findings.join("\n")).toContain("must be strings");
  });

  test.each([
    { field: "maxContextFiles", values: [0, 21, 8.5, "8"] },
    { field: "maxContextTokens", values: [999, 30001, 12000.5, "12000"] },
  ])("rejects out-of-range $field values", ({ field, values }) => {
    for (const value of values) {
      const result = inspectRetrievalHintsContract(block(JSON.stringify({ [field]: value })));
      expect(result.state, `${field}=${JSON.stringify(value)}`).toBe("invalid");
    }
  });

  test("accepts boundary context budgets", () => {
    expect(
      inspectRetrievalHintsContract(
        block(JSON.stringify({ maxContextFiles: 1, maxContextTokens: 1000 })),
      ),
    ).toEqual({ state: "valid" });
    expect(
      inspectRetrievalHintsContract(
        block(JSON.stringify({ maxContextFiles: 20, maxContextTokens: 30000 })),
      ),
    ).toEqual({ state: "valid" });
  });
});
