import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { CLI_BIN_NAME, PACKAGE_NAME, packageVersion } from "./package-meta.js";

export const FACTORY_PACKAGE_NAME = PACKAGE_NAME;
export const FACTORY_PACKAGE_SCRIPT = "factory";
export const FACTORY_PACKAGE_SCRIPT_COMMAND = CLI_BIN_NAME;

interface PackageJsonShape {
  name?: string;
  packageManager?: string;
  bin?: string | Record<string, string>;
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

function exactVersionNpxPrefix(): string {
  const version = packageVersion();
  if (version === "0.0.0") return CLI_BIN_NAME;
  return `npx --yes ${PACKAGE_NAME}@${version}`;
}

export type PackageManagerRunner = "npm" | "pnpm" | "yarn" | "bun";

export function packageManagerRunner(
  projectRoot: string,
  parsed: PackageJsonShape,
): PackageManagerRunner {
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

function scriptRunnerPrefix(runner: PackageManagerRunner): string {
  if (runner === "pnpm") return "pnpm factory";
  if (runner === "yarn") return "yarn factory";
  if (runner === "bun") return "bun run factory";
  return "npm run factory --";
}

function execRunnerPrefix(runner: PackageManagerRunner): string {
  if (runner === "pnpm") return `pnpm exec ${CLI_BIN_NAME}`;
  if (runner === "yarn") return `yarn ${CLI_BIN_NAME}`;
  if (runner === "bun") return `bunx ${CLI_BIN_NAME}`;
  return `npm exec -- ${CLI_BIN_NAME}`;
}

function safeFactorySourceBin(bin: string | undefined): string | undefined {
  if (!bin || !/^[A-Za-z0-9_./-]+$/.test(bin)) return undefined;
  if (bin.startsWith("/") || bin.split("/").includes("..")) return undefined;
  return bin;
}

function factorySourceBin(parsed: PackageJsonShape): string | undefined {
  if (parsed.name !== PACKAGE_NAME) return undefined;
  if (typeof parsed.bin === "string") return safeFactorySourceBin(parsed.bin);
  if (typeof parsed.bin === "object" && parsed.bin !== null) {
    return safeFactorySourceBin(parsed.bin[CLI_BIN_NAME]);
  }
  return undefined;
}

export function hasFactoryDependency(parsed: PackageJsonShape): boolean {
  const dependencyBlocks: unknown[] = [
    parsed.dependencies,
    parsed.devDependencies,
    parsed.optionalDependencies,
  ];
  return dependencyBlocks.some(
    (dependencies) =>
      typeof dependencies === "object" &&
      dependencies !== null &&
      Object.hasOwn(dependencies, FACTORY_PACKAGE_NAME),
  );
}

/**
 * Canonical CLI invocation prefix for a project. Package-script and
 * package-manager exec forms are used only when sfactory is a declared local
 * dependency. An sfactory source checkout uses its locally built bin because
 * npm cannot npx a package whose name and exact version match the checkout
 * itself. Other projects fall back to an exact-version npx invocation rather
 * than assuming that a global sfactory binary exists.
 */
export function inferCliPrefix(projectRoot: string, packageJsonContent?: string): string {
  let parsed: PackageJsonShape | null;
  if (packageJsonContent !== undefined) {
    try {
      parsed = JSON.parse(packageJsonContent) as PackageJsonShape;
    } catch {
      parsed = null;
    }
  } else {
    parsed = readPackageJson(projectRoot);
  }
  if (parsed && hasFactoryDependency(parsed)) {
    const runner = packageManagerRunner(projectRoot, parsed);
    if (parsed.scripts?.[FACTORY_PACKAGE_SCRIPT] === FACTORY_PACKAGE_SCRIPT_COMMAND) {
      return scriptRunnerPrefix(runner);
    }
    return execRunnerPrefix(runner);
  }
  const sourceBin = parsed ? factorySourceBin(parsed) : undefined;
  if (sourceBin) return `node ${sourceBin}`;
  return exactVersionNpxPrefix();
}
