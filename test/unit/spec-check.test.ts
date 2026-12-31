import { describe, expect, test } from "vitest";
import {
  checkIssueSpec,
  SPEC_BODY_MAX_CHARS,
  SPEC_MAX_ACCEPTANCE_CRITERIA,
} from "../../src/core/spec-check.js";

const criterion = (id: string) =>
  `    { "id": "${id}", "criterion": "observable ${id}", "verification": "manual" }`;

const criteriaBlock = (ids: string[]) =>
  ["```factory-acceptance-criteria", "[", ids.map(criterion).join(",\n"), "]", "```"].join("\n");

function spec(overrides: {
  goal?: string;
  acceptance?: string;
  affected?: string;
  outOfScope?: string;
  verification?: string;
  risk?: string;
}): string {
  return [
    "## Goal",
    overrides.goal ?? "Do the thing.",
    "",
    "## Acceptance criteria",
    overrides.acceptance ?? "- the thing works",
    "",
    "## Affected areas",
    overrides.affected ?? "src/core/example.ts",
    "",
    "## Out of scope",
    overrides.outOfScope ?? "everything else",
    "",
    "## Verification",
    overrides.verification ?? "npm run verify",
    "",
    "## Risk",
    overrides.risk ?? "low",
  ].join("\n");
}

describe("checkIssueSpec", () => {
  test("reports no findings for a complete bounded spec", () => {
    const result = checkIssueSpec(spec({ acceptance: criteriaBlock(["a", "b"]) }));
    expect(result).toEqual({ ok: true, findings: [] });
  });

  test("flags each missing required section", () => {
    const result = checkIssueSpec("## Goal\nOnly a goal.\n");
    expect(result.ok).toBe(false);
    const missing = result.findings
      .filter((finding) => finding.code === "missing-section")
      .map((finding) => finding.message);
    expect(missing.join("\n")).toContain("acceptance criteria");
    expect(missing.join("\n")).toContain("affected areas");
    expect(missing.join("\n")).toContain("out of scope");
    expect(missing.join("\n")).toContain("verification");
    expect(missing.join("\n")).toContain("risk");
    expect(missing.join("\n")).not.toContain("goal");
  });

  test("ignores required headings that appear only inside fenced code blocks", () => {
    const body = spec({}).replace(
      "## Goal",
      ["Example:", "```markdown", "## Goal", "fake example heading", "```"].join("\n"),
    );
    const result = checkIssueSpec(body);
    expect(
      result.findings.some(
        (finding) => finding.code === "missing-section" && finding.message.includes("'goal'"),
      ),
    ).toBe(true);
  });

  test("still detects headings outside fences when a spec quotes markdown", () => {
    const body = spec({
      goal: ["```markdown", "## Risk", "fake example heading", "```", "Real goal text."].join("\n"),
    });
    const result = checkIssueSpec(body);
    const missing = result.findings
      .filter((finding) => finding.code === "missing-section")
      .map((finding) => finding.message);
    expect(missing.join("\n")).not.toContain("goal");
    expect(missing.join("\n")).not.toContain("risk");
  });

  test("flags bodies at or beyond the spec budget", () => {
    const result = checkIssueSpec(spec({}).padEnd(SPEC_BODY_MAX_CHARS, "x"));
    expect(result.findings.some((finding) => finding.code === "body-too-long")).toBe(true);
  });

  test("flags more than the acceptance criteria budget from structured entries", () => {
    const ids = Array.from(
      { length: SPEC_MAX_ACCEPTANCE_CRITERIA + 1 },
      (_, index) => `criterion-${index}`,
    );
    const result = checkIssueSpec(spec({ acceptance: criteriaBlock(ids) }));
    expect(result.findings.some((finding) => finding.code === "too-many-acceptance-criteria")).toBe(
      true,
    );
  });

  test("counts prose acceptance criteria when no structured block exists", () => {
    const acceptance = Array.from(
      { length: SPEC_MAX_ACCEPTANCE_CRITERIA + 1 },
      (_, index) => `- prose criterion ${index}`,
    ).join("\n");
    const result = checkIssueSpec(spec({ acceptance }));
    expect(result.findings.some((finding) => finding.code === "too-many-acceptance-criteria")).toBe(
      true,
    );
  });

  test("surfaces invalid acceptance-criteria blocks", () => {
    const result = checkIssueSpec(
      spec({ acceptance: "```factory-acceptance-criteria\n{broken\n```" }),
    );
    expect(result.findings.some((finding) => finding.code === "invalid-acceptance-criteria")).toBe(
      true,
    );
  });

  test("surfaces invalid retrieval-hints blocks", () => {
    const result = checkIssueSpec(spec({ affected: "```factory-retrieval-hints\n{broken\n```" }));
    expect(result.findings.some((finding) => finding.code === "invalid-retrieval-hints")).toBe(
      true,
    );
  });

  test("a valid retrieval-hints block produces no findings", () => {
    const result = checkIssueSpec(
      spec({
        affected:
          "```factory-retrieval-hints\n" +
          JSON.stringify({ affectedPaths: ["src/a.ts"], maxContextFiles: 4 }) +
          "\n```",
      }),
    );
    expect(result).toEqual({ ok: true, findings: [] });
  });
});
