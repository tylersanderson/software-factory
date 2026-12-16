import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeRelative } from "../core/fs-safety.js";

export function backupProjectFile(projectRoot: string, relativePath: string): string | null {
  const rel = normalizeRelative(relativePath);
  const source = path.join(projectRoot, rel);
  if (!existsSync(source) || !lstatSync(source).isFile()) return null;
  const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  const backupRelative = normalizeRelative(path.join(".factory", "backups", `${rel}.${stamp}.bak`));
  const backupPath = path.join(projectRoot, backupRelative);
  mkdirSync(path.dirname(backupPath), { recursive: true });
  copyFileSync(source, backupPath);
  chmodSync(backupPath, 0o600);
  return backupRelative;
}
