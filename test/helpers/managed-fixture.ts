import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { syncProject, type SyncOptions } from "../../src/sync/sync-project.js";
import { loadManifest, writeManifest, type FactoryManifest } from "../../src/sync/manifest.js";
import { hashContent } from "../../src/sync/write-files.js";
import { writeFactoryConfig } from "./git-fixture.js";
import { packageRoot } from "../../src/core/package-meta.js";

export function installManagedProject(
  repo: string,
  configExtra: Record<string, unknown> = {},
  options: SyncOptions = {},
): FactoryManifest {
  writeFactoryConfig(repo, configExtra);
  const result = syncProject(repo, { packageScripts: false, ...options });
  if (result.conflicts.length > 0) {
    throw new Error(`managed fixture install conflicts: ${result.conflicts.join("; ")}`);
  }
  const manifest = loadManifest(repo);
  if (!manifest) throw new Error("managed fixture did not write a manifest");
  return manifest;
}

export function readManagedManifest(repo: string): FactoryManifest {
  const manifest = loadManifest(repo);
  if (!manifest) throw new Error("managed manifest is missing");
  return manifest;
}

export function writeManagedManifest(repo: string, manifest: FactoryManifest): void {
  writeManifest(repo, manifest);
}

export function injectManagedFile(
  repo: string,
  relativePath: string,
  content: string | Buffer,
  options: { modifyContent?: string | Buffer; version?: string } = {},
): void {
  const absolute = path.join(repo, ...relativePath.split("/"));
  mkdirSync(path.dirname(absolute), { recursive: true });
  const onDisk = options.modifyContent ?? content;
  writeFileSync(absolute, onDisk);
  const manifest = readManagedManifest(repo);
  manifest.files[relativePath] = hashContent(content);
  if (options.version) manifest.version = options.version;
  writeManagedManifest(repo, manifest);
}

export function setManifestVersion(repo: string, version: string): void {
  const manifest = readManagedManifest(repo);
  manifest.version = version;
  writeManagedManifest(repo, manifest);
}

export function requireFile(repo: string, relativePath: string): string {
  const absolute = path.join(repo, ...relativePath.split("/"));
  if (!existsSync(absolute)) throw new Error(`expected file is missing: ${relativePath}`);
  return readFileSync(absolute, "utf8");
}

/**
 * Creates `node_modules/sfactory` inside the fixture repo (or a parent for
 * hoisted-resolution tests) as a symlink to the real sfactory package root,
 * so linked-mode hooks exercise genuine Node ESM resolution of
 * `import("sfactory/hook")` offline. Uses a junction on Windows.
 */
export function linkLocalSfactoryPackage(repo: string, parentDir?: string): void {
  const nodeModules = path.join(parentDir ?? repo, "node_modules");
  mkdirSync(nodeModules, { recursive: true });
  const linkPath = path.join(nodeModules, "sfactory");
  if (existsSync(linkPath)) return;
  symlinkSync(packageRoot(), linkPath, process.platform === "win32" ? "junction" : "dir");
}
