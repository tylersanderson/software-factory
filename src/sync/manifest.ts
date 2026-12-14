import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./write-files.js";

export interface FactoryManifest {
  package: string;
  version: string;
  schemaVersion: 1;
  files: Record<string, string>;
}

export function manifestPath(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "manifest.json");
}

export function loadManifest(projectRoot: string): FactoryManifest | null {
  const filePath = manifestPath(projectRoot);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as FactoryManifest;
  } catch {
    return null;
  }
}

export function writeManifest(projectRoot: string, manifest: FactoryManifest): void {
  writeFileAtomic(manifestPath(projectRoot), `${JSON.stringify(manifest, null, 2)}\n`);
}
