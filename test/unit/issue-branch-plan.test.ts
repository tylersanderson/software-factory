import { describe, expect, test } from "vitest";
import { planIssueBranchSelection } from "../../src/core/issue-branch-plan.js";

const base = {
  issueNumber: 42,
  canonicalBranch: "feat/issue-42-work",
  canonicalBranchExists: false,
  alternateBranches: [],
  reuseBranch: false,
  baseBranch: "main",
  worktreeDir: "/tmp/wt",
};

describe("planIssueBranchSelection", () => {
  test("selects the canonical branch for a fresh issue", () => {
    expect(planIssueBranchSelection(base)).toEqual({
      branch: "feat/issue-42-work",
      warnings: [],
    });
  });

  test("refuses implicit reuse of an existing canonical branch", () => {
    expect(() => planIssueBranchSelection({ ...base, canonicalBranchExists: true })).toThrow(
      /already exists but is not checked out/,
    );
  });

  test("reuses an existing canonical branch only with explicit opt-in", () => {
    const plan = planIssueBranchSelection({
      ...base,
      canonicalBranchExists: true,
      reuseBranch: true,
    });
    expect(plan.branch).toBe("feat/issue-42-work");
    expect(plan.warnings.join("\n")).toContain("reusing existing issue branch");
  });

  test("refuses non-canonical alternates without explicit opt-in", () => {
    expect(() =>
      planIssueBranchSelection({ ...base, alternateBranches: ["fix/issue-42-old"] }),
    ).toThrow(/do not match the canonical branch/);
  });

  test("refuses to choose among multiple alternates even with opt-in", () => {
    expect(() =>
      planIssueBranchSelection({
        ...base,
        reuseBranch: true,
        alternateBranches: ["fix/issue-42-a", "chore/issue-42-b"],
      }),
    ).toThrow(/multiple existing branches/);
  });

  test("selects a single alternate with explicit opt-in and warns", () => {
    const plan = planIssueBranchSelection({
      ...base,
      reuseBranch: true,
      alternateBranches: ["fix/issue-42-old"],
    });
    expect(plan.branch).toBe("fix/issue-42-old");
    expect(plan.warnings.join("\n")).toContain("non-canonical issue branch");
  });
});
