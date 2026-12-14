import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type FactoryConfig } from "../core/config.js";
import { inferCliCommands } from "./cli-invocation.js";
import { renderProjectContext } from "./context.js";
import { renderHooksFile } from "./hooks.js";
import { loadManifest, writeManifest, type FactoryManifest } from "./manifest.js";
import { mergeAgentsBlock } from "./merge-agents.js";
import { renderPackageJsonWithFactoryScripts } from "./package-scripts.js";
import {
  ensureNoSymlinkPath,
  hashContent,
  listFilesRecursive,
  normalizeRelative,
  removeEmptyParents,
  writeFileAtomic,
} from "./write-files.js";

export interface SyncOptions {
  config?: FactoryConfig;
  check?: boolean;
  dryRun?: boolean;
  force?: boolean;
  packageScripts?: boolean;
  installGitHook?: boolean;
  templates?: boolean;
}

export interface SyncResult {
  changed: string[];
  conflicts: string[];
  actions: string[];
}

function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
}

function packageVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(path.join(packageRoot(), "package.json"), "utf8")) as {
      version?: string;
    };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function readAsset(...parts: string[]): string {
  return readFileSync(path.join(packageRoot(), "assets", ...parts), "utf8");
}

function addConflict(result: SyncResult, message: string): void {
  if (!result.conflicts.includes(message)) result.conflicts.push(message);
}

function writeGeneratedFile(
  projectRoot: string,
  relativePath: string,
  content: string,
  result: SyncResult,
  options: SyncOptions,
  executable = false,
): void {
  const absolute = path.join(projectRoot, relativePath);
  ensureNoSymlinkPath(projectRoot, relativePath);
  const current = existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
  if (current === content) {
    if (executable && !options.check && !options.dryRun) chmodSync(absolute, 0o755);
    return;
  }
  result.changed.push(relativePath);
  result.actions.push(`${current === null ? "create" : "update"} ${relativePath}`);
  if (!options.check && !options.dryRun) {
    writeFileAtomic(absolute, content, executable ? 0o755 : undefined);
  }
}

function syncManagedGeneratedFile(
  projectRoot: string,
  relativePath: string,
  content: string,
  manifestFiles: Record<string, string>,
  newManifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
  executable = false,
): void {
  const rel = normalizeRelative(relativePath);
  const absolute = path.join(projectRoot, rel);
  const desiredHash = hashContent(content);
  newManifestFiles[rel] = desiredHash;
  ensureNoSymlinkPath(projectRoot, rel);
  if (!existsSync(absolute)) {
    result.changed.push(rel);
    result.actions.push(`create ${rel}`);
    if (!options.check && !options.dryRun)
      writeFileAtomic(absolute, content, executable ? 0o755 : undefined);
    return;
  }
  const existingHash = hashContent(readFileSync(absolute));
  const oldHash = manifestFiles[rel];
  if (!options.force && oldHash && oldHash !== existingHash && existingHash !== desiredHash) {
    addConflict(result, `${rel} was modified after installation; use --force to overwrite`);
    return;
  }
  if (!options.force && !oldHash && existingHash !== desiredHash) {
    addConflict(result, `${rel} already exists and is not managed by software-factory`);
    return;
  }
  if (existingHash !== desiredHash) {
    result.changed.push(rel);
    result.actions.push(`update ${rel}`);
    if (!options.check && !options.dryRun)
      writeFileAtomic(absolute, content, executable ? 0o755 : undefined);
  } else if (executable && !options.check && !options.dryRun) {
    chmodSync(absolute, 0o755);
  }
}

function syncManagedDirectory(
  projectRoot: string,
  sourceDir: string,
  destinationRelative: string,
  manifestFiles: Record<string, string>,
  newManifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
): void {
  if (!existsSync(sourceDir))
    throw new Error(`required package asset directory is missing: ${sourceDir}`);
  const destination = path.join(projectRoot, destinationRelative);
  ensureNoSymlinkPath(projectRoot, normalizeRelative(destinationRelative));
  const desired = listFilesRecursive(sourceDir).filter(
    (entry) =>
      !normalizeRelative(destinationRelative).startsWith(".factory/runtime") ||
      (entry.relativePath.endsWith(".js") &&
        (entry.relativePath.startsWith("core/") || entry.relativePath.startsWith("hooks/"))),
  );
  const existing = listFilesRecursive(destination);
  const prefix = `${normalizeRelative(destinationRelative)}/`;

  for (const desiredFile of desired) {
    const rel = normalizeRelative(path.join(destinationRelative, desiredFile.relativePath));
    newManifestFiles[rel] = desiredFile.hash;
  }

  for (const existingFile of existing) {
    const rel = normalizeRelative(path.join(destinationRelative, existingFile.relativePath));
    const desiredFile = desired.find((entry) => entry.relativePath === existingFile.relativePath);
    const oldHash = manifestFiles[rel];
    if (!desiredFile) {
      if (rel === ".factory/runtime/package.json") {
        // This file is generated outside the copied dist tree and is checked by
        // syncManagedGeneratedFile below.
        continue;
      }
      if (!options.force && (!oldHash || oldHash !== existingFile.hash)) {
        addConflict(
          result,
          `${rel} exists inside a managed directory but is not a recognized managed file`,
        );
      } else {
        result.changed.push(rel);
        result.actions.push(`remove stale managed file ${rel}`);
        if (!options.check && !options.dryRun) {
          rmSync(existingFile.absolutePath, { force: true });
          removeEmptyParents(destination, path.dirname(existingFile.absolutePath));
        }
      }
      continue;
    }

    if (
      !options.force &&
      oldHash &&
      oldHash !== existingFile.hash &&
      existingFile.hash !== desiredFile.hash
    ) {
      addConflict(result, `${rel} was modified after installation; use --force to overwrite`);
      continue;
    }
    if (!options.force && !oldHash && existingFile.hash !== desiredFile.hash) {
      addConflict(result, `${rel} already exists and is not managed by software-factory`);
      continue;
    }
    if (existingFile.hash !== desiredFile.hash) {
      result.changed.push(rel);
      result.actions.push(`update ${rel}`);
      if (!options.check && !options.dryRun) {
        ensureNoSymlinkPath(projectRoot, rel);
        writeFileAtomic(path.join(projectRoot, rel), readFileSync(desiredFile.absolutePath));
      }
    }
  }

  for (const desiredFile of desired) {
    const rel = normalizeRelative(path.join(destinationRelative, desiredFile.relativePath));
    const absolute = path.join(projectRoot, rel);
    if (!existsSync(absolute)) {
      result.changed.push(rel);
      result.actions.push(`create ${rel}`);
      if (!options.check && !options.dryRun) {
        ensureNoSymlinkPath(projectRoot, rel);
        writeFileAtomic(absolute, readFileSync(desiredFile.absolutePath));
      }
    }
  }

  // Remove manifest entries for files no longer in this managed directory.
  for (const key of Object.keys(newManifestFiles)) {
    if (
      key.startsWith(prefix) &&
      !desired.some(
        (file) => normalizeRelative(path.join(destinationRelative, file.relativePath)) === key,
      )
    ) {
      delete newManifestFiles[key];
    }
  }
}

function renderPrePush(baseBranch: string): string {
  return readAsset("templates", "pre-push").replaceAll("{{baseBranch}}", baseBranch);
}

function syncProjectInternal(projectRoot: string, options: SyncOptions = {}): SyncResult {
  const result: SyncResult = { changed: [], conflicts: [], actions: [] };
  const config = options.config ?? loadConfig(projectRoot);
  const manifest = loadManifest(projectRoot);
  const oldFiles = manifest?.files ?? {};
  const newFiles: Record<string, string> = {};

  syncManagedDirectory(
    projectRoot,
    path.join(packageRoot(), "dist"),
    ".factory/runtime",
    oldFiles,
    newFiles,
    result,
    options,
  );
  for (const skill of ["factory-spec", "factory-run", "factory-triage", "factory-review"]) {
    syncManagedDirectory(
      projectRoot,
      path.join(packageRoot(), "assets", "skills", skill),
      path.join(".agents", "skills", skill),
      oldFiles,
      newFiles,
      result,
      options,
    );
  }

  if (options.packageScripts) {
    const renderedPackage = renderPackageJsonWithFactoryScripts(projectRoot);
    if (renderedPackage)
      writeGeneratedFile(projectRoot, "package.json", renderedPackage, result, options);
  }

  syncManagedGeneratedFile(
    projectRoot,
    ".factory/context.md",
    renderProjectContext(config, inferCliCommands(projectRoot)),
    oldFiles,
    newFiles,
    result,
    options,
  );
  syncManagedGeneratedFile(
    projectRoot,
    ".factory/runtime/package.json",
    '{ "type": "module" }\n',
    oldFiles,
    newFiles,
    result,
    options,
  );
  writeGeneratedFile(
    projectRoot,
    ".devin/hooks.v1.json",
    renderHooksFile(projectRoot),
    result,
    options,
  );

  const agentsBody = readAsset("templates", "AGENTS.factory.md").replaceAll(
    "{{baseBranch}}",
    config.baseBranch,
  );
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  const mergedAgents = mergeAgentsBlock(
    existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : null,
    agentsBody,
  );
  writeGeneratedFile(projectRoot, "AGENTS.md", mergedAgents, result, options);

  const gitHookPath = ".githooks/pre-push";
  const shouldSyncGitHook = options.installGitHook === true || oldFiles[gitHookPath] !== undefined;
  if (shouldSyncGitHook) {
    syncManagedGeneratedFile(
      projectRoot,
      gitHookPath,
      renderPrePush(config.baseBranch),
      oldFiles,
      newFiles,
      result,
      options,
      true,
    );
  }

  if (options.templates) {
    const templateRoot = path.join(packageRoot(), "assets", "templates", "github");
    for (const file of listFilesRecursive(templateRoot)) {
      const rel = path.join(".github", file.relativePath);
      const absolute = path.join(projectRoot, rel);
      if (
        existsSync(absolute) &&
        readFileSync(absolute, "utf8") !== readFileSync(file.absolutePath, "utf8") &&
        !options.force
      ) {
        addConflict(result, `${normalizeRelative(rel)} already exists; not overwriting template`);
        continue;
      }
      writeGeneratedFile(
        projectRoot,
        rel,
        readFileSync(file.absolutePath, "utf8"),
        result,
        options,
      );
    }
  }

  if (result.conflicts.length > 0) return result;

  if (!options.check && !options.dryRun) {
    mkdirSync(path.join(projectRoot, ".factory"), { recursive: true });
    const nextManifest: FactoryManifest = {
      package: "@tylersanderson/software-factory",
      version: packageVersion(),
      schemaVersion: 1,
      files: {
        ...Object.fromEntries(
          Object.entries(oldFiles).filter(
            ([key]) =>
              !key.startsWith(".factory/runtime/") && !key.startsWith(".agents/skills/factory-"),
          ),
        ),
        ...newFiles,
      },
    };
    writeManifest(projectRoot, nextManifest);
  }

  return result;
}

export function syncProject(projectRoot: string, options: SyncOptions = {}): SyncResult {
  if (!options.check && !options.dryRun) {
    const preflight = syncProjectInternal(projectRoot, { ...options, check: true });
    if (preflight.conflicts.length > 0) return preflight;
  }
  return syncProjectInternal(projectRoot, options);
}
