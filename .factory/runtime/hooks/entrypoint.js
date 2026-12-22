import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export function isDirectExecution(moduleUrl) {
    try {
        return Boolean(process.argv[1] &&
            realpathSync.native(fileURLToPath(moduleUrl)) ===
                realpathSync.native(path.resolve(process.argv[1])));
    }
    catch {
        return false;
    }
}
