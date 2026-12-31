import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync, } from "node:fs";
import path from "node:path";
import { isRecord } from "./json-util.js";
import { FactoryError } from "./errors.js";
import { compareProcessIdentity, processStartToken } from "./process-liveness.js";
const activeLocks = new Set();
function sanitizeLockName(name) {
    const sanitized = name.replace(/[^A-Za-z0-9._-]/g, "-");
    if (!sanitized || sanitized === "." || sanitized === "..") {
        throw new FactoryError("INVALID_INPUT", `invalid factory lock name: ${name}`);
    }
    return sanitized;
}
function processAppearsAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === "EPERM";
    }
}
function readLockMetadata(lockDir) {
    try {
        const parsed = JSON.parse(readFileSync(path.join(lockDir, "lock.json"), "utf8"));
        if (!isRecord(parsed))
            return {};
        return {
            ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
            ...(typeof parsed.pidToken === "string" ? { pidToken: parsed.pidToken } : {}),
            ...(typeof parsed.startedAt === "string" ? { startedAt: parsed.startedAt } : {}),
        };
    }
    catch {
        return {};
    }
}
function clearIfStale(lockDir) {
    const metadata = readLockMetadata(lockDir);
    if (metadata.pid !== undefined) {
        if (processAppearsAlive(metadata.pid)) {
            // A live PID with a different start token is PID reuse: the recorded
            // owner is gone and the lock is stale. When tokens are unavailable the
            // PID-only fallback is deliberate, and lock error messages carry
            // operator-verification instructions.
            if (compareProcessIdentity(metadata.pid, metadata.pidToken) === "different") {
                rmSync(lockDir, { recursive: true, force: true });
                return true;
            }
            return false;
        }
        rmSync(lockDir, { recursive: true, force: true });
        return true;
    }
    // A lock with no metadata may be a crash in the tiny mkdir/write window. Do
    // not remove a young lock because another process may still be creating it.
    try {
        const ageMs = Date.now() - statSync(lockDir).mtimeMs;
        if (ageMs < 60_000)
            return false;
    }
    catch {
        return false;
    }
    rmSync(lockDir, { recursive: true, force: true });
    return true;
}
function removeEmptyDirectory(dir) {
    try {
        rmdirSync(dir);
        return true;
    }
    catch {
        return false;
    }
}
function canonicalProjectRoot(projectRoot) {
    const resolved = path.resolve(projectRoot);
    try {
        const real = path.normalize(realpathSync.native(resolved));
        return process.platform === "win32" ? real.toLowerCase() : real;
    }
    catch {
        return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    }
}
export function factoryLockPath(projectRoot, name) {
    return path.join(canonicalProjectRoot(projectRoot), ".factory", "locks", `${sanitizeLockName(name)}.lock`);
}
export function withFactoryLock(projectRoot, name, fn) {
    const lockDir = factoryLockPath(projectRoot, name);
    const activeKey = `${process.pid}:${lockDir}`;
    if (activeLocks.has(activeKey))
        return fn();
    const locksRoot = path.dirname(lockDir);
    mkdirSync(locksRoot, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            mkdirSync(lockDir);
            const pidToken = processStartToken(process.pid);
            writeFileSync(path.join(lockDir, "lock.json"), `${JSON.stringify({ pid: process.pid, ...(pidToken ? { pidToken } : {}), startedAt: new Date().toISOString() }, null, 2)}\n`);
            activeLocks.add(activeKey);
            try {
                return fn();
            }
            finally {
                activeLocks.delete(activeKey);
                rmSync(lockDir, { recursive: true, force: true });
                if (removeEmptyDirectory(locksRoot)) {
                    removeEmptyDirectory(path.dirname(locksRoot));
                }
            }
        }
        catch (error) {
            if (error.code !== "EEXIST")
                throw error;
            if (attempt === 0 && clearIfStale(lockDir))
                continue;
            const metadata = readLockMetadata(lockDir);
            const owner = metadata.pid ? `pid ${metadata.pid}` : "an unknown process";
            throw new FactoryError("OPERATION_IN_PROGRESS", `another sfactory operation is already running for this checkout (${owner}); wait for it to finish. If it is not running, remove stale lock ${lockDir} or rerun after it is automatically detected as stale`, { cause: error });
        }
    }
    throw new FactoryError("OPERATION_IN_PROGRESS", `unable to acquire factory lock: ${lockDir}`);
}
export function hasFactoryLock(projectRoot, name) {
    return existsSync(factoryLockPath(projectRoot, name));
}
