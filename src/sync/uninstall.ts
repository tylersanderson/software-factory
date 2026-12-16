import { existsSync, readFileSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { hashContent, writeFileAtomic } from "./write-files.js";
import { loadManifest } from "./manifest.js";
import { removeFactoryScriptsFromPackageJson } from "./package-scripts.js";
import { syncProject, type SyncOptions, type SyncResult } from "./sync-project.js";
import { runGit } from "../core/git.js";

export interface UninstallOptions extends SyncOptions {
  includeConfig?: boolean;
}

function removeTrackedFile(
  projectRoot: string,
  relativePath: string,
  result: SyncResult,
  options: UninstallOptions,
): void {
  const absolute = path.join(projectRoot, relativePath);
  if (!existsSync(absolute)) return;
  const manifest = loadManifest(projectRoot);
  const expectedHash = manifest?.files[relativePath];
  const actualHash = hashContent(readFileSync(absolute));
  if (!options.force && expectedHash && expectedHash !== actualHash) {
    if (
      !result.conflicts.includes(
        `${relativePath} was modified after installation; use --force to remove it`,
      )
    ) {
      result.conflicts.push(
        `${relativePath} was modified after installation; use --force to remove it`,
      );
    }
    return;
  }
  result.changed.push(relativePath);
  result.actions.push(`remove ${relativePath}`);
  if (!options.check && !options.dryRun) rmSync(absolute, { force: true });
}

function removeEmptyFactoryDirectory(
  projectRoot: string,
  result: SyncResult,
  options: UninstallOptions,
): void {
  const factoryDir = path.join(projectRoot, ".factory");
  if (!existsSync(factoryDir)) return;
  if (readdirSync(factoryDir).length > 0) return;
  result.actions.push("remove empty .factory directory");
  if (!options.check && !options.dryRun) rmdirSync(factoryDir);
}

export function uninstallProject(projectRoot: string, options: UninstallOptions = {}): SyncResult {
  const result: SyncResult = { changed: [], conflicts: [], actions: [] };
  let config;
  try {
    config = loadConfig(projectRoot);
  } catch {
    config = undefined;
  }
  if (config) {
    const disabled = syncProject(projectRoot, {
      ...options,
      packageScripts: false,
      config: {
        ...config,
        agents: { ...config.agents, targets: [] },
      },
    });
    result.changed.push(...disabled.changed);
    result.actions.push(...disabled.actions);
    result.conflicts.push(...disabled.conflicts);
    if (result.conflicts.length > 0) return result;
  }

  const packageRemoval = removeFactoryScriptsFromPackageJson(projectRoot);
  if (packageRemoval) {
    result.conflicts.push(...packageRemoval.conflicts);
    if (packageRemoval.changed && packageRemoval.conflicts.length === 0) {
      result.changed.push("package.json");
      result.actions.push("remove factory package.json aliases");
      if (!options.check && !options.dryRun) {
        writeFileAtomic(path.join(projectRoot, "package.json"), packageRemoval.content);
      }
    }
  }

  removeTrackedFile(projectRoot, ".factory/context.md", result, options);
  removeTrackedFile(projectRoot, ".githooks/pre-push", result, options);
  removeTrackedFile(projectRoot, ".factory/manifest.json", result, options);
  if (options.includeConfig)
    removeTrackedFile(projectRoot, ".factory/config.json", result, options);

  if (result.conflicts.length > 0) return result;
  removeEmptyFactoryDirectory(projectRoot, result, options);

  const hooksPath = runGit(projectRoot, ["config", "--get", "core.hooksPath"], {
    allowFailure: true,
  }).stdout.trim();
  const gitHooksDir = path.join(projectRoot, ".githooks");
  const gitHooksEmpty = !existsSync(gitHooksDir) || readdirSync(gitHooksDir).length === 0;
  if (hooksPath === ".githooks" && gitHooksEmpty) {
    result.actions.push("unset core.hooksPath (.githooks)");
    if (!options.check && !options.dryRun) {
      runGit(projectRoot, ["config", "--unset", "core.hooksPath"], { allowFailure: true });
    }
  }
  return result;
}
