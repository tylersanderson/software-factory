/**
 * Best-effort process-identity verification beyond bare PID existence.
 *
 * PID-only liveness (`process.kill(pid, 0)`) cannot distinguish a reused PID:
 * a stale lock or journal can look owned when an unrelated process now holds
 * the recorded PID. Where the platform exposes a process start token, capture
 * it at lock/journal creation and compare it later — a mismatch proves reuse.
 * Where unavailable, callers fall back to PID-only behavior; that fallback is
 * deliberate and documented, never silent.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
export function processStartToken(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return undefined;
    if (process.platform === "linux") {
        try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
            const close = stat.lastIndexOf(")");
            if (close >= 0) {
                const fields = stat
                    .slice(close + 1)
                    .trim()
                    .split(/\s+/);
                // Field 22 (starttime, clock ticks since boot) is index 19 once the
                // pid/comm prefix is stripped; it is unique for the lifetime of a boot.
                const starttime = fields[19];
                if (starttime && /^\d+$/.test(starttime))
                    return `proc:${starttime}`;
            }
        }
        catch {
            // fall through to ps
        }
    }
    if (process.platform === "win32") {
        try {
            const out = execFileSync("powershell.exe", [
                "-NoProfile",
                "-Command",
                `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate`,
            ], { encoding: "utf8", timeout: 3_000, stdio: ["pipe", "pipe", "pipe"] }).trim();
            if (out)
                return `win:${out}`;
        }
        catch {
            return undefined;
        }
        return undefined;
    }
    try {
        const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
            encoding: "utf8",
            timeout: 3_000,
            stdio: ["pipe", "pipe", "pipe"],
        }).trim();
        if (out)
            return `ps:${out}`;
    }
    catch {
        return undefined;
    }
    return undefined;
}
export function compareProcessIdentity(pid, expectedToken, inspector = processStartToken) {
    if (!expectedToken)
        return "unknown";
    const current = inspector(pid);
    if (!current)
        return "unknown";
    return current === expectedToken ? "same" : "different";
}
