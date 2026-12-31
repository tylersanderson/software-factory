import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FACTORY_SKILLS } from "../../src/core/skills.js";
import { EXPECTED_ASSET_FILES } from "../../scripts/release-artifact-utils.mjs";
import { asset, expectSafetyClauses } from "../helpers/workflow-assets.js";

describe("factory-conflict-repair workflow asset safety contracts", () => {
  test("factory-conflict-repair retains ownership, semantic-review, continuity, and push prohibitions", () => {
    expectSafetyClauses(asset("skills", "factory-conflict-repair", "SKILL.md"), [
      "exactly one matching registered issue worktree",
      "coherent issue lifecycle/ownership evidence",
      "clean worktree",
      "remote-head continuity",
      "inspect new upstream commits and overlapping files",
      "semantic-merge review",
      "sfactory worktree verify <issue-number>",
      "invoke the independent factory-review workflow",
      "--kind integration",
      "before push",
      "server-side head is unchanged",
      "ancestor of the new local head",
      "explicit same-name issue-branch refspec",
      "never run gh pr merge",
      "never use force-push or --no-verify",
      "never commit or push directly to the configured base branch",
      "never mutate lifecycle labels directly",
      "--repo <owner/repo>",
      "that workflow owns ci failure classification, external-blockage reporting, and lifecycle escalation decisions",
      "sfactory issue transition <issue-number> --to factory:failed",
      "sfactory issue transition <issue-number> --to factory:needs-human",
      "vendored runtime/config compatibility skew",
      "sfactory --cwd <issue-worktree> sync",
      "do not hand-edit .factory/runtime",
      "restart eligibility inspection",
    ]);
  });

  test("factory-conflict-repair is packaged and present on generated skill surfaces", () => {
    const skill = "factory-conflict-repair";
    const packagedSkill = `assets/skills/${skill}/SKILL.md`;
    const packageJson = JSON.parse(readFileSync(path.resolve("package.json"), "utf8")) as {
      files: string[];
    };
    expect(FACTORY_SKILLS).toContain(skill);
    expect(packageJson.files).toContain(packagedSkill);
    expect(EXPECTED_ASSET_FILES.has(packagedSkill)).toBe(true);
    expect(readFileSync(path.resolve(".agents/skills", skill, "SKILL.md"), "utf8")).toBe(
      asset("skills", skill, "SKILL.md"),
    );
  });
});
