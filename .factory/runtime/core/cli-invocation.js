import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CLI_BIN_NAME, PACKAGE_NAME, packageVersion } from "./package-meta.js";
import { quoteWindowsBatchArgument } from "./windows-executable.js";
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
function exactVersionNpxPrefix() {
    const version = packageVersion();
    if (version === "0.0.0")
        return CLI_BIN_NAME;
    return `npx --yes ${PACKAGE_NAME}@${version}`;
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
function safeFactorySourceBin(bin) {
    if (!bin || !/^[A-Za-z0-9_./-]+$/.test(bin))
        return undefined;
    if (bin.startsWith("/") || bin.split("/").includes(".."))
        return undefined;
    return bin;
}
function factorySourceBin(parsed) {
    if (parsed.name !== PACKAGE_NAME)
        return undefined;
    if (typeof parsed.bin === "string")
        return safeFactorySourceBin(parsed.bin);
    if (typeof parsed.bin === "object" && parsed.bin !== null) {
        return safeFactorySourceBin(parsed.bin[CLI_BIN_NAME]);
    }
    return undefined;
}
export function hasFactoryDependency(parsed) {
    const dependencyBlocks = [
        parsed.dependencies,
        parsed.devDependencies,
        parsed.optionalDependencies,
    ];
    return dependencyBlocks.some((dependencies) => typeof dependencies === "object" &&
        dependencies !== null &&
        Object.hasOwn(dependencies, FACTORY_PACKAGE_NAME));
}
/**
 * Canonical CLI invocation prefix for a project. Package-script and
 * package-manager exec forms are used only when sfactory is a declared local
 * dependency. An sfactory source checkout uses its locally built bin because
 * npm cannot npx a package whose name and exact version match the checkout
 * itself. Other projects fall back to an exact-version npx invocation rather
 * than assuming that a global sfactory binary exists.
 */
export function inferCliPrefix(projectRoot, packageJsonContent) {
    let parsed;
    if (packageJsonContent !== undefined) {
        try {
            parsed = JSON.parse(packageJsonContent);
        }
        catch {
            parsed = null;
        }
    }
    else {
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
    if (sourceBin)
        return `node ${sourceBin}`;
    return exactVersionNpxPrefix();
}
const POSIX_SAFE_ARGUMENT = /^[A-Za-z0-9_@%+=:,./-]+$/;
const WINDOWS_SAFE_ARGUMENT = /^[A-Za-z0-9_@+=:,./\\-]+$/;
export function quoteOperatorShellArgument(value, shell, force = false) {
    if (shell === "posix") {
        if (!force && value && POSIX_SAFE_ARGUMENT.test(value))
            return value;
        return `'${value.replaceAll("'", "'\\''")}'`;
    }
    if (shell === "powershell") {
        if (!force && value && WINDOWS_SAFE_ARGUMENT.test(value))
            return value;
        return `'${value.replaceAll("'", "''")}'`;
    }
    if (!force && value && WINDOWS_SAFE_ARGUMENT.test(value))
        return value;
    return quoteWindowsBatchArgument(value);
}
function operatorInvocationText(cliPrefix, args, shell) {
    const renderedArgs = args
        .map((arg, index) => quoteOperatorShellArgument(arg, shell, args[index - 1] === "--cwd"))
        .join(" ");
    return renderedArgs ? `${cliPrefix} ${renderedArgs}` : cliPrefix;
}
export function renderOperatorPrimaryCheckoutCommand(primaryRoot, cliPrefix, args, shell) {
    const primary = quoteOperatorShellArgument(primaryRoot, shell, true);
    const invocation = operatorInvocationText(cliPrefix, args, shell);
    if (shell === "posix")
        return `cd ${primary} && ${invocation}`;
    if (shell === "powershell") {
        return `try { Set-Location -LiteralPath ${primary} -ErrorAction Stop; ${invocation} } catch { throw }`;
    }
    return `cd /d ${primary} && ${invocation}`;
}
function operatorStepList(primaryRoot, cliPrefix, commands, shell) {
    return commands
        .map((args) => `\`${renderOperatorPrimaryCheckoutCommand(primaryRoot, cliPrefix, args, shell)}\``)
        .join(" and then ");
}
export function formatPrimaryCheckoutCommandGuidance(primaryRoot, cliPrefix, commands, platform = process.platform) {
    if (platform === "win32") {
        const noun = commands.length === 1 ? "command" : "commands";
        return [
            `run the shell-appropriate ${noun} from the trusted primary checkout:`,
            `- PowerShell: ${operatorStepList(primaryRoot, cliPrefix, commands, "powershell")}`,
            `- Command Prompt (cmd): ${operatorStepList(primaryRoot, cliPrefix, commands, "cmd")}`,
        ].join("\n");
    }
    return `run exactly ${operatorStepList(primaryRoot, cliPrefix, commands, "posix")} from the trusted primary checkout in a POSIX shell (bash, zsh, or sh)`;
}
