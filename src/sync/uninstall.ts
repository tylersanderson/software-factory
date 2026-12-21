import { existsSync, lstatSync, readFileSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";
import { configPathFor, loadBaseConfig } from "../core/config.js";
import { hashContent, removeEmptyParents, writeFileAtomic } from "./write-files.js";
import { loadManifest, type FactoryManifest } from "./manifest.js";
import { removeFactoryScriptsFromPackageJson } from "./package-scripts.js";
import {
  assertOnlyPublicOptions,
  syncProjectWithInternalOptions,
  type SyncResult,
} from "./sync-project.js";
import { runGit } from "../core/git.js";
import { withFactoryLock } from "../core/lock.js";
import {
  assertNoInterruptedOperation,
  clearOperationJournal,
  writeOperationJournal,
} from "./journal.js";
import { backupProjectFile } from "./backup.js";
import { ensureNoSymlinkPath } from "../core/fs-safety.js";

export interface UninstallOptions {
  check?: boolean;
  dryRun?: boolean;
  force?: boolean;
  includeConfig?: boolean;
}

interface InternalUninstallOptions extends UninstallOptions {
  skipInterruptedOperationCheck?: boolean;
}

interface RemovalOptions extends UninstallOptions {
  allowUntrackedStateFile?: boolean;
}

function removalConflict(result: SyncResult, message: string): void {
  if (!result.conflicts.includes(message)) result.conflicts.push(message);
}

function removeTrackedFile(
  projectRoot: string,
  relativePath: string,
  result: SyncResult,
  options: RemovalOptions,
): void {
  const absolute = path.join(projectRoot, relativePath);
  if (!existsSync(absolute)) return;
  // A symlink anywhere along the path (typically a replaced .factory parent)
  // would redirect reads and deletion outside the project. Never follow it:
  // report a conflict and leave the path for manual operator review.
  try {
    ensureNoSymlinkPath(projectRoot, relativePath);
  } catch {
    removalConflict(
      result,
      `${relativePath} contains a symlink in its path; refusing to read or remove it automatically — inspect and remove it manually`,
    );
    return;
  }
  const manifest = loadManifest(projectRoot);
  const expectedHash = manifest?.files[relativePath];
  const actualHash = hashContent(readFileSync(absolute));
  if (!options.force) {
    if (!expectedHash && options.allowUntrackedStateFile !== true) {
      removalConflict(
        result,
        `${relativePath} exists but is not recorded as factory-managed; remove it manually after review or rerun with --force`,
      );
      return;
    }
    if (expectedHash && expectedHash !== actualHash) {
      removalConflict(
        result,
        `${relativePath} was modified after installation; use --force to remove it`,
      );
      return;
    }
  }
  result.changed.push(relativePath);
  result.actions.push(`remove ${relativePath}`);
  if (!options.check && !options.dryRun) {
    const potentiallyUserData =
      relativePath === ".factory/config.json" ||
      (!expectedHash && options.allowUntrackedStateFile !== true) ||
      (expectedHash !== undefined && expectedHash !== actualHash);
    if (
      potentiallyUserData &&
      (options.force === true || relativePath === ".factory/config.json")
    ) {
      const backup = backupProjectFile(projectRoot, relativePath);
      if (backup) result.actions.push(`backup ${relativePath} -> ${backup}`);
    }
    rmSync(absolute, { force: true });
    removeEmptyParents(projectRoot, path.dirname(absolute));
  }
}

function removeManifestOwnedFiles(
  projectRoot: string,
  manifest: FactoryManifest,
  result: SyncResult,
  options: UninstallOptions,
): void {
  for (const relativePath of Object.keys(manifest.files).sort()) {
    removeTrackedFile(projectRoot, relativePath, result, options);
  }
}

function removeEmptyFactoryDirectory(
  projectRoot: string,
  result: SyncResult,
  options: UninstallOptions,
): void {
  const factoryDir = path.join(projectRoot, ".factory");
  if (!existsSync(factoryDir)) return;
  // Never traverse or remove through a symlinked .factory directory.
  try {
    if (lstatSync(factoryDir).isSymbolicLink()) return;
  } catch {
    return;
  }
  if (readdirSync(factoryDir).length > 0) return;
  result.actions.push("remove empty .factory directory");
  if (!options.check && !options.dryRun) rmdirSync(factoryDir);
}

function uninstallProjectInternal(projectRoot: string, options: UninstallOptions): SyncResult {
  const result: SyncResult = { changed: [], conflicts: [], actions: [] };
  const configPath = configPathFor(projectRoot);
  const hasConfig = existsSync(configPath);
  const config = hasConfig ? loadBaseConfig(projectRoot) : undefined;
  if (config) {
    const disabled = syncProjectWithInternalOptions(projectRoot, {
      check: options.check,
      dryRun: options.dryRun,
      force: options.force,
      packageScripts: false,
      journalOperation: "uninstall",
      journalOperationOptions: { includeConfig: options.includeConfig === true },
      config: {
        ...config,
        agents: { ...config.agents, targets: [] },
      },
    });
    result.changed.push(...disabled.changed);
    result.actions.push(...disabled.actions);
    result.conflicts.push(...disabled.conflicts);
    if (result.conflicts.length > 0) return result;
  } else {
    const manifest = loadManifest(projectRoot);
    if (manifest) removeManifestOwnedFiles(projectRoot, manifest, result, options);
  }

  const packageRemoval = removeFactoryScriptsFromPackageJson(projectRoot);
  if (packageRemoval) {
    result.conflicts.push(...packageRemoval.conflicts);
    for (const note of packageRemoval.notes ?? []) result.actions.push(`note: ${note}`);
    if (packageRemoval.changed && packageRemoval.conflicts.length === 0) {
      result.changed.push("package.json");
      result.actions.push("remove factory package.json aliases");
      if (!options.check && !options.dryRun) {
        writeFileAtomic(path.join(projectRoot, "package.json"), packageRemoval.content);
      }
    }
  }

  removeTrackedFile(projectRoot, ".factory/context.md", result, options);
  removeTrackedFile(projectRoot, ".factory/hook.mjs", result, options);
  removeTrackedFile(projectRoot, ".factory/.gitignore", result, options);
  removeTrackedFile(projectRoot, ".factory/config.schema.json", result, options);
  removeTrackedFile(projectRoot, ".factory/config.local.schema.json", result, options);
  removeTrackedFile(projectRoot, ".githooks/pre-push", result, options);
  if (options.includeConfig) {
    removeTrackedFile(projectRoot, ".factory/config.json", result, {
      ...options,
      allowUntrackedStateFile: true,
    });
  }

  if (result.conflicts.length > 0) return result;

  removeTrackedFile(projectRoot, ".factory/manifest.json", result, {
    ...options,
    allowUntrackedStateFile: true,
  });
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

const PUBLIC_UNINSTALL_OPTION_KEYS = new Set(["check", "dryRun", "force", "includeConfig"]);

export function uninstallProject(projectRoot: string, options: UninstallOptions = {}): SyncResult {
  assertOnlyPublicOptions(options, PUBLIC_UNINSTALL_OPTION_KEYS, "uninstallProject");
  return uninstallProjectWithInternalOptions(projectRoot, options);
}

export function uninstallProjectWithInternalOptions(
  projectRoot: string,
  options: InternalUninstallOptions = {},
): SyncResult {
  return withFactoryLock(projectRoot, "mutation", () => {
    const mutating = options.check !== true && options.dryRun !== true;
    if (mutating && options.skipInterruptedOperationCheck !== true) {
      assertNoInterruptedOperation(projectRoot);
    }
    if (mutating) {
      const preflight = uninstallProjectInternal(projectRoot, { ...options, dryRun: true });
      if (preflight.conflicts.length > 0) return preflight;
      writeOperationJournal(projectRoot, "uninstall", preflight.actions, {
        force: options.force === true,
        includeConfig: options.includeConfig === true,
      });
    }
    const result = uninstallProjectInternal(projectRoot, options);
    if (mutating && result.conflicts.length === 0) clearOperationJournal(projectRoot);
    return result;
  });
}
