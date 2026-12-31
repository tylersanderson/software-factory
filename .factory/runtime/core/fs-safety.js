import { lstatSync } from "node:fs";
import { FactoryError } from "./errors.js";
import path from "node:path";
export function normalizeRelative(filePath) {
    return filePath.split(path.sep).join("/");
}
export function ensureNoSymlinkPath(root, relativePath) {
    const parts = relativePath.split(/[\\/]+/).filter(Boolean);
    let current = root;
    for (const part of parts) {
        current = path.join(current, part);
        try {
            if (lstatSync(current).isSymbolicLink()) {
                throw new FactoryError("INVALID_INPUT", `refusing to write through symlink: ${normalizeRelative(path.relative(root, current))}`);
            }
        }
        catch (error) {
            if (error.code === "ENOENT")
                continue;
            throw error;
        }
    }
}
export function pathIsSymlink(target) {
    try {
        return lstatSync(target).isSymbolicLink();
    }
    catch {
        return false;
    }
}
export function groupOrOtherPermitted(target) {
    if (process.platform === "win32")
        return false;
    try {
        return (lstatSync(target).mode & 0o077) !== 0;
    }
    catch {
        return false;
    }
}
export function recordStoreContainmentProblem(directory, description) {
    return pathIsSymlink(path.dirname(directory)) || pathIsSymlink(directory)
        ? `${description} contains a symlink; refusing to trust it`
        : undefined;
}
