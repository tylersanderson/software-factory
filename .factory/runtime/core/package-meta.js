import { readFileSync } from "node:fs";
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
    try {
        const parsed = JSON.parse(readFileSync(path.join(packageRoot(), "package.json"), "utf8"));
        return parsed.version ?? "0.0.0";
    }
    catch {
        return "0.0.0";
    }
}
