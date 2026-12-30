import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { extractSkillFrontmatter, parseSkillFrontmatter } from "../../src/agents/adapters.js";
import { asset } from "../helpers/workflow-assets.js";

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
});
