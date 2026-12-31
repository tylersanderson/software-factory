import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { extractSkillFrontmatter, parseSkillFrontmatter } from "../../src/agents/adapters.js";
import { asset, normalized } from "../helpers/workflow-assets.js";

describe("workflow asset frontmatter contracts", () => {
  test("every skill has valid YAML name/description frontmatter matching its directory", () => {
    for (const directory of readdirSync(path.resolve("assets/skills"), { withFileTypes: true })) {
      if (!directory.isDirectory()) continue;
      const content = asset("skills", directory.name, "SKILL.md");
      const frontmatter = parseSkillFrontmatter(content);
      expect(frontmatter, directory.name).not.toBeNull();
      expect(frontmatter?.name).toBe(directory.name);
      expect(frontmatter?.description.length).toBeGreaterThan(20);
    }
  });

  test.each([
    ["factory-run", "<issue-number>"],
    ["factory-review", "<issue-number>"],
    ["factory-spec", "[issue-number]"],
    ["factory-triage", "<pr-number>"],
    ["factory-ci-repair", "<pr-number>"],
    ["factory-conflict-repair", "<pr-number>"],
  ])("%s frontmatter carries an argument hint", (skill, hint) => {
    const content = asset("skills", skill, "SKILL.md");
    const frontmatter = parseSkillFrontmatter(content);
    expect(frontmatter, skill).not.toBeNull();
    expect(frontmatter?.raw).toContain(`argument-hint: "${hint}"`);
    expect(frontmatter?.argumentHint).toBe(hint);
  });

  test("each skill documents its slash-command argument as the issue or PR number", () => {
    const cases: Array<[string, string]> = [
      ["factory-run", "is <issue-number>"],
      ["factory-review", "is <issue-number>"],
      ["factory-triage", "is <pr-number>"],
      ["factory-ci-repair", "is <pr-number>"],
      ["factory-conflict-repair", "is <pr-number>"],
    ];
    for (const [skill, clause] of cases) {
      const text = normalized(asset("skills", skill, "SKILL.md"));
      expect(text, `${skill} missing input statement`).toContain(
        "the text after the skill name in a slash-command invocation",
      );
      expect(text, `${skill} missing argument role`).toContain(clause);
      expect(text, `${skill} missing bare-integer rule`).toContain(
        "a bare integer, 123 or #123, is always that number; never ask what it refers to",
      );
    }
    const spec = normalized(asset("skills", "factory-spec", "SKILL.md"));
    expect(spec).toContain("a bare integer, 123 or #123, is always the issue number");
    expect(spec).toContain("never ask what it refers to");
  });

  test("skill frontmatter regression validation handles quoted colons and rejects malformed YAML", () => {
    const description =
      "Review changes since a fixed point on two independent axes: Standards compliance and Spec compliance.";
    const valid = `---\nname: factory-review\ndescription: "${description}"\n---\n\n# factory-review\n`;
    expect(parseSkillFrontmatter(valid)).toMatchObject({
      name: "factory-review",
      description,
    });
    expect(extractSkillFrontmatter(valid).description).toBe(description);

    const unquotedColon = valid.replace(`"${description}"`, description);
    expect(parseSkillFrontmatter(unquotedColon)).toBeNull();
    expect(parseSkillFrontmatter(valid.replace("\n---\n", "\n"))).toBeNull();
    expect(parseSkillFrontmatter(valid.replace("name: factory-review\n", ""))).toBeNull();
  });

  test("optional argument-hint is accepted while unknown keys remain malformed", () => {
    const base =
      '---\nname: factory-run\ndescription: "Implement a factory-ready issue."\n---\n\n# factory-run\n';
    const withHint = base.replace("---\n\n#", 'argument-hint: "<issue-number>"\n---\n\n#');
    expect(parseSkillFrontmatter(withHint)).toMatchObject({
      name: "factory-run",
      argumentHint: "<issue-number>",
    });
    expect(parseSkillFrontmatter(withHint)?.raw).toContain("argument-hint");
    expect(parseSkillFrontmatter(base)?.argumentHint).toBeUndefined();

    const withUnknown = base.replace("---\n\n#", "license: MIT\n---\n\n#");
    expect(parseSkillFrontmatter(withUnknown)).toBeNull();
  });
});
