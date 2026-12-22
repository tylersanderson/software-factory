import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CLI_BIN_NAME, PACKAGE_NAME } from "./package-meta.js";
export const FACTORY_PACKAGE_NAME = PACKAGE_NAME;
export const FACTORY_PACKAGE_SCRIPT = "factory";
export const FACTORY_PACKAGE_SCRIPT_COMMAND = CLI_BIN_NAME;
function readPackageJson(projectRoot) {
    const packagePath = path.join(projectRoot, "package.json");
    if (!existsSync(packagePath))
        return null;
    try {
        return JSON.parse(readFileSync(packagePath, "utf8"));
    }
    catch {
        return null;
    }
}
export function packageManagerRunner(projectRoot, parsed) {
    const packageManager = parsed.packageManager ?? "";
    if (packageManager.startsWith("pnpm@"))
        return "pnpm";
    if (packageManager.startsWith("yarn@"))
        return "yarn";
    if (packageManager.startsWith("bun@"))
        return "bun";
    if (existsSync(path.join(projectRoot, "pnpm-lock.yaml")))
        return "pnpm";
    if (existsSync(path.join(projectRoot, "yarn.lock")))
        return "yarn";
    if (existsSync(path.join(projectRoot, "bun.lock")) ||
        existsSync(path.join(projectRoot, "bun.lockb"))) {
        return "bun";
    }
    return "npm";
}
function scriptRunnerPrefix(runner) {
    if (runner === "pnpm")
        return "pnpm factory";
    if (runner === "yarn")
        return "yarn factory";
    if (runner === "bun")
        return "bun run factory";
    return "npm run factory --";
}
function execRunnerPrefix(runner) {
    if (runner === "pnpm")
        return `pnpm exec ${CLI_BIN_NAME}`;
    if (runner === "yarn")
        return `yarn ${CLI_BIN_NAME}`;
    if (runner === "bun")
        return `bunx ${CLI_BIN_NAME}`;
    return `npm exec -- ${CLI_BIN_NAME}`;
}
export function hasFactoryDependency(parsed) {
    return Boolean(parsed.dependencies?.[FACTORY_PACKAGE_NAME] ??
        parsed.devDependencies?.[FACTORY_PACKAGE_NAME] ??
        parsed.optionalDependencies?.[FACTORY_PACKAGE_NAME]);
}
/**
 * Canonical CLI invocation prefix for a project. Every sfactory
 * command in `.factory/context.md` is rendered through this prefix so agents
 * never invoke a bare `sfactory` binary that may not be on PATH when
 * the package is a local devDependency.
 */
export function inferCliPrefix(projectRoot, packageJsonContent) {
    let parsed;
    if (packageJsonContent !== undefined) {
        try {
            parsed = JSON.parse(packageJsonContent);
        }
        catch {
            return CLI_BIN_NAME;
        }
    }
    else {
        parsed = readPackageJson(projectRoot);
    }
    if (!parsed)
        return CLI_BIN_NAME;
    const runner = packageManagerRunner(projectRoot, parsed);
    if (parsed.scripts?.[FACTORY_PACKAGE_SCRIPT] === FACTORY_PACKAGE_SCRIPT_COMMAND) {
        return scriptRunnerPrefix(runner);
    }
    if (hasFactoryDependency(parsed)) {
        return execRunnerPrefix(runner);
    }
    return CLI_BIN_NAME;
}
