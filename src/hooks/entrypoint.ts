import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function isDirectExecution(moduleUrl: string): boolean {
  try {
    return Boolean(
      process.argv[1] &&
      realpathSync(fileURLToPath(moduleUrl)) === realpathSync(path.resolve(process.argv[1])),
    );
  } catch {
    return false;
  }
}
