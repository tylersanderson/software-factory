import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const REQUIRED_SPLIT_SUITES = [
  "test/unit/workflow-assets-factory-run.test.ts",
  "test/unit/workflow-assets-factory-ci-repair.test.ts",
  "test/unit/workflow-assets-factory-conflict-repair.test.ts",
  "test/unit/workflow-assets-review-skills.test.ts",
  "test/unit/workflow-assets-frontmatter.test.ts",
  "test/unit/workflow-assets-templates-context.test.ts",
  "test/unit/docs-contract-cli-surface.test.ts",
  "test/unit/docs-contract-readme.test.ts",
  "test/unit/docs-contract-docs.test.ts",
  "test/unit/docs-contract-examples.test.ts",
  "test/integration/pr-merge-readiness-ready.test.ts",
  "test/integration/pr-merge-readiness-blocked.test.ts",
  "test/integration/pr-merge-readiness-indeterminate.test.ts",
  "test/integration/pr-merge-readiness-cli.test.ts",
] as const;

describe("split test suite enumeration", () => {
  test.each(REQUIRED_SPLIT_SUITES)("%s exists and declares at least one test", (file) => {
    const absolute = path.resolve(file);
    expect(existsSync(absolute), `${file} is missing`).toBe(true);
    const source = readFileSync(absolute, "utf8");
    expect(source, `${file} declares no tests`).toMatch(/\btest(?:\.each)?\s*\(/);
  });
});
