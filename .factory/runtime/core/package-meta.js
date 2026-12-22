import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export function packageRoot() {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
}
export const PACKAGE_NAME = "sfactory";
export const CLI_BIN_NAME = "sfactory";
export const JSON_TYPE_PREFIX = "sfactory";
export function packageName() {
    return PACKAGE_NAME;
}
export function packageVersion() {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    for (const packageJsonPath of [
        path.resolve(moduleDir, "../package.json"),
        path.join(packageRoot(), "package.json"),
    ]) {
        if (!existsSync(packageJsonPath))
            continue;
        try {
            const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8"));
            if (parsed.version)
                return parsed.version;
        }
        catch {
            continue;
        }
    }
    return "0.0.0";
}
