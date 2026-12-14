import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const FACTORY_PACKAGE_SCRIPTS: Record<string, string> = {
  "factory:worktree": "software-factory worktree create",
  "factory:worktree:clean": "software-factory worktree clean",
  "factory:worktree:pr": "software-factory worktree create-pr",
  "factory:worktree:pr:clean": "software-factory worktree clean-pr",
};

export function renderPackageJsonWithFactoryScripts(projectRoot: string): string | null {
  const packagePath = path.join(projectRoot, "package.json");
  if (!existsSync(packagePath)) return null;
  const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
    scripts?: Record<string, string>;
  };
  parsed.scripts = { ...(parsed.scripts ?? {}) };
  for (const [name, command] of Object.entries(FACTORY_PACKAGE_SCRIPTS)) {
    if (!parsed.scripts[name] || parsed.scripts[name].includes("scripts/factory/worktree")) {
      parsed.scripts[name] = command;
    }
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}
