import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { packageVersion } from "../core/package-meta.js";

export interface FactoryCliCommands {
  issueCreate: string;
  issueClean: string;
  prCreate: string;
  prClean: string;
}

export const DIRECT_COMMANDS: FactoryCliCommands = {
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

function isExactPackageVersion(version: string | undefined): version is string {
  return (
    typeof version === "string" &&
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)
  );
}

interface PackageJsonShape {
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function readPackageJson(projectRoot: string): PackageJsonShape | null {
  const packagePath = path.join(projectRoot, "package.json");
  if (!existsSync(packagePath)) return null;
  try {
    return JSON.parse(readFileSync(packagePath, "utf8")) as PackageJsonShape;
  } catch {
    return null;
  }
}

function packageManagerRunner(
  projectRoot: string,
  parsed: PackageJsonShape,
): "npm" | "pnpm" | "yarn" | "bun" {
  const packageManager = parsed.packageManager ?? "";
  if (packageManager.startsWith("pnpm@")) return "pnpm";
  if (packageManager.startsWith("yarn@")) return "yarn";
  if (packageManager.startsWith("bun@")) return "bun";
  if (existsSync(path.join(projectRoot, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(path.join(projectRoot, "yarn.lock"))) return "yarn";
  if (
    existsSync(path.join(projectRoot, "bun.lock")) ||
    existsSync(path.join(projectRoot, "bun.lockb"))
  ) {
    return "bun";
  }
  return "npm";
}

function aliasedCommands(runner: ReturnType<typeof packageManagerRunner>): FactoryCliCommands {
  if (runner === "pnpm") {
    return {
      issueCreate: "pnpm factory:worktree",
      issueClean: "pnpm factory:worktree:clean",
      prCreate: "pnpm factory:worktree:pr",
      prClean: "pnpm factory:worktree:pr:clean",
    };
  }
  if (runner === "yarn") {
    return {
      issueCreate: "yarn factory:worktree",
      issueClean: "yarn factory:worktree:clean",
      prCreate: "yarn factory:worktree:pr",
      prClean: "yarn factory:worktree:pr:clean",
    };
  }
  if (runner === "bun") {
    return {
      issueCreate: "bun run factory:worktree",
      issueClean: "bun run factory:worktree:clean",
      prCreate: "bun run factory:worktree:pr",
      prClean: "bun run factory:worktree:pr:clean",
    };
  }
  return {
    issueCreate: "npm run factory:worktree --",
    issueClean: "npm run factory:worktree:clean --",
    prCreate: "npm run factory:worktree:pr --",
    prClean: "npm run factory:worktree:pr:clean --",
  };
}

export function inferCliCommands(
  projectRoot: string,
  packageJsonContent?: string,
): FactoryCliCommands {
  let parsed: PackageJsonShape | null;
  if (packageJsonContent !== undefined) {
    try {
      parsed = JSON.parse(packageJsonContent) as PackageJsonShape;
    } catch {
      return DIRECT_COMMANDS;
    }
  } else {
    parsed = readPackageJson(projectRoot);
  }
  if (!parsed) return DIRECT_COMMANDS;

  const scripts = parsed.scripts ?? {};
  if (
    scripts["factory:worktree"]?.includes("software-factory worktree create") &&
    scripts["factory:worktree:clean"]?.includes("software-factory worktree clean") &&
    scripts["factory:worktree:pr"]?.includes("software-factory worktree create-pr") &&
    scripts["factory:worktree:pr:clean"]?.includes("software-factory worktree clean-pr")
  ) {
    return aliasedCommands(packageManagerRunner(projectRoot, parsed));
  }
  const packageName = "@tylersanderson/software-factory";
  const declaredVersion =
    parsed.dependencies?.[packageName] ??
    parsed.devDependencies?.[packageName] ??
    parsed.optionalDependencies?.[packageName];
  if (declaredVersion) {
    const invocationVersion = isExactPackageVersion(declaredVersion)
      ? declaredVersion
      : packageVersion();
    return directCommands(
      `npx --package @tylersanderson/software-factory@${invocationVersion} software-factory`,
    );
  }
  return DIRECT_COMMANDS;
}
