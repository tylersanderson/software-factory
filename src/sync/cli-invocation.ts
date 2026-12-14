import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface FactoryCliCommands {
  issueCreate: string;
  issueClean: string;
  prCreate: string;
  prClean: string;
}

const DIRECT_COMMANDS: FactoryCliCommands = {
  issueCreate: "software-factory worktree create",
  issueClean: "software-factory worktree clean",
  prCreate: "software-factory worktree create-pr",
  prClean: "software-factory worktree clean-pr",
};

function directCommands(prefix: string): FactoryCliCommands {
  return {
    issueCreate: `${prefix} worktree create`,
    issueClean: `${prefix} worktree clean`,
    prCreate: `${prefix} worktree create-pr`,
    prClean: `${prefix} worktree clean-pr`,
  };
}

export function inferCliCommands(projectRoot: string): FactoryCliCommands {
  const packagePath = path.join(projectRoot, "package.json");
  if (!existsSync(packagePath)) return DIRECT_COMMANDS;
  try {
    const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const scripts = parsed.scripts ?? {};
    if (
      scripts["factory:worktree"]?.includes("software-factory worktree create") &&
      scripts["factory:worktree:clean"]?.includes("software-factory worktree clean") &&
      scripts["factory:worktree:pr"]?.includes("software-factory worktree create-pr") &&
      scripts["factory:worktree:pr:clean"]?.includes("software-factory worktree clean-pr")
    ) {
      return {
        issueCreate: "npm run factory:worktree --",
        issueClean: "npm run factory:worktree:clean --",
        prCreate: "npm run factory:worktree:pr --",
        prClean: "npm run factory:worktree:pr:clean --",
      };
    }
    const packageName = "@tylersanderson/software-factory";
    if (
      parsed.dependencies?.[packageName] ||
      parsed.devDependencies?.[packageName] ||
      parsed.optionalDependencies?.[packageName]
    ) {
      return directCommands("npx software-factory");
    }
  } catch {
    return DIRECT_COMMANDS;
  }
  return DIRECT_COMMANDS;
}
