import { readFileSync } from "node:fs";
import path from "node:path";
import {
  extractSkillFrontmatter,
  FACTORY_SKILLS,
  type FactorySkillName,
} from "../agents/adapters.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { loadConfig } from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { githubRepoArgs } from "../core/github.js";
import { JSON_TYPE_PREFIX, packageRoot } from "../core/package-meta.js";
import {
  buildProjectContextSections,
  isProjectContextSectionId,
  PROJECT_CONTEXT_SECTION_IDS,
  renderProjectContext,
  type ProjectContextSections,
} from "../sync/context.js";

export interface ContextCommandData {
  installMode: "linked" | "vendored";
  cliPrefix: string;
  githubRepo: string | null;
  markdown: string;
  sections: ProjectContextSections;
}

export function buildContextCommandData(projectCwd: string): ContextCommandData {
  const config = loadConfig(projectCwd);
  const cliPrefix = inferCliPrefix(projectCwd);
  const githubRepo = githubRepoArgs(projectCwd, config.provider.remote)[1] ?? null;
  const markdown = renderProjectContext(config, cliPrefix, githubRepo ?? undefined);
  const sections = buildProjectContextSections(config, cliPrefix, githubRepo ?? undefined);
  return {
    installMode: config.installMode ?? "vendored",
    cliPrefix,
    githubRepo,
    markdown,
    sections,
  };
}

export function printContextCommand(projectCwd: string, json: boolean, sectionId?: string): void {
  if (sectionId !== undefined && !isProjectContextSectionId(sectionId)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `unknown context section: ${sectionId}; available sections: ${PROJECT_CONTEXT_SECTION_IDS.join(", ")}`,
    );
  }
  const data = buildContextCommandData(projectCwd);
  const selected = sectionId === undefined ? undefined : data.sections[sectionId];
  if (json) {
    if (selected) {
      process.stdout.write(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            type: `${JSON_TYPE_PREFIX}.context-section`,
            installMode: data.installMode,
            cliPrefix: data.cliPrefix,
            githubRepo: data.githubRepo,
            section: selected,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(
        `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.context`, ...data }, null, 2)}\n`,
      );
    }
  } else if (selected) {
    process.stdout.write(`## ${selected.title}\n\n${selected.markdown}\n`);
  } else {
    process.stdout.write(data.markdown);
  }
}

function readSkillSource(skill: FactorySkillName): string {
  return readFileSync(path.join(packageRoot(), "assets", "skills", skill, "SKILL.md"), "utf8");
}

export function printSkillCommand(
  name: string | undefined,
  json: boolean,
  projectCwd: string,
): void {
  if (name === undefined || name === "list") {
    const skills = FACTORY_SKILLS.map((skill) => {
      const frontmatter = extractSkillFrontmatter(readSkillSource(skill));
      return { name: skill, description: frontmatter.description };
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ schemaVersion: 1, type: `${JSON_TYPE_PREFIX}.skill-list`, skills }, null, 2)}\n`,
      );
    } else {
      for (const skill of skills) {
        process.stdout.write(`${skill.name}\t${skill.description}\n`);
      }
    }
    return;
  }
  if (!(FACTORY_SKILLS as readonly string[]).includes(name)) {
    throw new FactoryError(
      "INVALID_INPUT",
      `unknown factory skill: ${name}; available skills: ${FACTORY_SKILLS.join(", ")}. Next: run '${inferCliPrefix(projectCwd)} skill list' or '${inferCliPrefix(projectCwd)} skill <name>'.`,
    );
  }
  process.stdout.write(readSkillSource(name as FactorySkillName));
}
