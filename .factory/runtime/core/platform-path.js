import path from "node:path";
/**
 * Git for Windows normally reports drive-native paths, but MSYS/MSYS2-derived
 * environments can report `/c/...`. Interpret that form only when the process
 * is actually running on Windows; on POSIX `/c` is an ordinary absolute path.
 */
export function normalizeMsysPath(value, platform = process.platform) {
    if (platform !== "win32")
        return value;
    const driveOnly = /^\/([a-zA-Z])$/.exec(value);
    if (driveOnly)
        return `${driveOnly[1].toUpperCase()}:/`;
    const drivePath = /^\/([a-zA-Z])\/(.*)$/.exec(value);
    if (drivePath)
        return `${drivePath[1].toUpperCase()}:/${drivePath[2] ?? ""}`;
    return value;
}
export function normalizeGitPathOutput(value) {
    return path.normalize(normalizeMsysPath(value));
}
export function resolveGitPathOutput(cwd, value) {
    const normalized = normalizeMsysPath(value);
    return path.isAbsolute(normalized) ? path.normalize(normalized) : path.resolve(cwd, normalized);
}
export function normalizeHostPathInput(value) {
    return normalizeMsysPath(value);
}
