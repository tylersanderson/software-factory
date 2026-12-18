import { createHash, randomUUID } from "node:crypto";
import { FactoryError } from "../core/errors.js";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { normalizeRelative } from "../core/fs-safety.js";

export function hashContent(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export function hashFile(filePath: string): string {
  return hashContent(readFileSync(filePath));
}

export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const temp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    let created = false;
    try {
      writeFileSync(temp, content, { ...(mode ? { mode } : {}), flag: "wx" });
      created = true;
      renameSync(temp, filePath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" && !created) continue;
      rmSync(temp, { force: true });
      throw error;
    }
  }
  throw new FactoryError(
    "INVALID_INPUT",
    `unable to create a unique temporary file for ${filePath}`,
  );
}

export interface FileEntry {
  relativePath: string;
  absolutePath: string;
  hash: string;
}

export function listFilesRecursive(root: string): FileEntry[] {
  try {
    if (lstatSync(root).isSymbolicLink()) {
      throw new FactoryError("INVALID_INPUT", `refusing to scan symlinked managed tree: ${root}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: FileEntry[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const absolutePath = path.join(dir, name);
      const stat = lstatSync(absolutePath);
      if (stat.isSymbolicLink()) {
        throw new FactoryError(
          "INVALID_INPUT",
          `refusing to scan symlink inside managed tree: ${absolutePath}`,
        );
      }
      if (stat.isDirectory()) walk(absolutePath);
      else if (stat.isFile()) {
        entries.push({
          relativePath: normalizeRelative(path.relative(root, absolutePath)),
          absolutePath,
          hash: hashFile(absolutePath),
        });
      }
    }
  };
  walk(root);
  return entries;
}

export function removeEmptyParents(root: string, start: string): void {
  let current = start;
  const normalizedRoot = path.resolve(root);
  while (
    path.resolve(current) !== normalizedRoot &&
    path.resolve(current).startsWith(normalizedRoot + path.sep)
  ) {
    if (!existsSync(current) || readdirSync(current).length > 0) break;
    rmdirSync(current);
    current = path.dirname(current);
  }
}
