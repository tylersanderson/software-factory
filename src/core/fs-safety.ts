import { lstatSync } from "node:fs";
import { FactoryError } from "./errors.js";
import path from "node:path";

export function normalizeRelative(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function ensureNoSymlinkPath(root: string, relativePath: string): void {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new FactoryError(
          "INVALID_INPUT",
          `refusing to write through symlink: ${normalizeRelative(path.relative(root, current))}`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
}
