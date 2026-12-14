import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export function normalizeRelative(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function hashContent(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export function hashFile(filePath: string): string {
  return hashContent(readFileSync(filePath));
}

export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(temp, content, mode ? { mode } : undefined);
  renameSync(temp, filePath);
}

export function ensureNoSymlinkPath(root: string, relativePath: string): void {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(
          `refusing to write through symlink: ${normalizeRelative(path.relative(root, current))}`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
}

export interface FileEntry {
  relativePath: string;
  absolutePath: string;
  hash: string;
}

export function listFilesRecursive(root: string): FileEntry[] {
  try {
    if (lstatSync(root).isSymbolicLink()) {
      throw new Error(`refusing to scan symlinked managed tree: ${root}`);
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
        throw new Error(`refusing to scan symlink inside managed tree: ${absolutePath}`);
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

export function removeFileIfExists(filePath: string): void {
  if (existsSync(filePath)) rmSync(filePath, { force: true });
}

export function removeEmptyParents(root: string, start: string): void {
  let current = start;
  const normalizedRoot = path.resolve(root);
  while (
    path.resolve(current).startsWith(normalizedRoot) &&
    path.resolve(current) !== normalizedRoot
  ) {
    if (!existsSync(current) || readdirSync(current).length > 0) break;
    rmSync(current, { recursive: false });
    current = path.dirname(current);
  }
}

export function copyFileInto(source: string, destination: string, mode?: number): void {
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  if (mode) writeFileSync(destination, readFileSync(destination), { mode });
}
