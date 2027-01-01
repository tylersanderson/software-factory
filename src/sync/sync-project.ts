import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { FactoryError } from "../core/errors.js";
import { isRuntimeDistFile } from "./runtime-manifest.js";
import path from "node:path";
import {
  AGENT_ADAPTERS,
  FACTORY_SKILLS,
  renderAgentHookFile,
  renderGeminiCommand,
  renderLinkedGeminiCommand,
  renderLinkedHookShim,
  renderLinkedSkillStub,
  renderLinkedWindsurfWorkflow,
  renderVendoredSkillReference,
  renderVendoredWindsurfWorkflow,
} from "../agents/adapters.js";
import { loadBaseConfig, type FactoryConfig, type AgentTarget } from "../core/config.js";
import { withFactoryLock } from "../core/lock.js";
import { ensureNoSymlinkPath, normalizeRelative } from "../core/fs-safety.js";
import { githubRepoArgs } from "../core/github.js";
import { packageName, packageRoot, packageVersion } from "../core/package-meta.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { renderProjectContext } from "./context.js";
import { loadManifest, writeManifest, type FactoryManifest } from "./manifest.js";
import {
  assertNoInterruptedOperation,
  clearOperationJournal,
  writeOperationJournal,
} from "./journal.js";
import { backupProjectFile } from "./backup.js";
import { mergeAgentsBlock, removeAgentsBlock } from "./merge-agents.js";
import { mergePrettierIgnoreBlock, removePrettierIgnoreBlock } from "./prettier-ignore.js";
import { mergePackageJsonWithFactoryScripts } from "./package-scripts.js";
import {
  hashContent,
  listFilesRecursive,
  removeEmptyParents,
  writeFileAtomic,
} from "./write-files.js";
import { getSyncTestingHooks } from "./test-hooks.js";

export interface SyncOptions {
  check?: boolean;
  dryRun?: boolean;
  force?: boolean;
  packageScripts?: boolean;
}

export interface InternalSyncOptions extends SyncOptions {
  config?: FactoryConfig;
  installGitHook?: boolean;
  templates?: boolean;
  journalOperation?: "sync" | "uninstall" | "init";
  journalOperationOptions?: Record<string, unknown>;
}

export interface SyncResult {
  changed: string[];
  conflicts: string[];
  actions: string[];
}

function readAsset(...parts: string[]): string {
  return readFileSync(path.join(packageRoot(), "assets", ...parts), "utf8");
}

function addConflict(result: SyncResult, message: string): void {
  if (!result.conflicts.includes(message)) result.conflicts.push(message);
}

function backupBeforeForce(
  projectRoot: string,
  relativePath: string,
  result: SyncResult,
  options: SyncOptions,
): void {
  if (options.force !== true || options.check === true || options.dryRun === true) return;
  const backup = backupProjectFile(projectRoot, relativePath);
  if (backup) result.actions.push(`backup ${relativePath} -> ${backup}`);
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
    if (current !== null) backupBeforeForce(projectRoot, relativePath, result, options);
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
  recordStaleManifestContentHash(rel, oldHash, existingHash, desiredHash, result);
  if (!options.force && oldHash && oldHash !== existingHash && existingHash !== desiredHash) {
    addConflict(result, `${rel} was modified after installation; use --force to overwrite`);
    return;
  }
  if (!options.force && !oldHash && existingHash !== desiredHash) {
    addConflict(result, `${rel} already exists and is not managed by sfactory`);
    return;
  }
  if (existingHash !== desiredHash) {
    result.changed.push(rel);
    result.actions.push(`update ${rel}`);
    if (!options.check && !options.dryRun) {
      backupBeforeForce(projectRoot, rel, result, options);
      writeFileAtomic(absolute, content, executable ? 0o755 : undefined);
    }
  } else if (executable && !options.check && !options.dryRun) {
    chmodSync(absolute, 0o755);
  }
}

function syncPrettierIgnore(
  projectRoot: string,
  enabled: boolean,
  result: SyncResult,
  options: SyncOptions,
): void {
  const relativePath = ".prettierignore";
  const absolute = path.join(projectRoot, relativePath);
  ensureNoSymlinkPath(projectRoot, relativePath);
  const existing = existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
  const next = enabled ? mergePrettierIgnoreBlock(existing) : removePrettierIgnoreBlock(existing);
  if (next === null) {
    if (existing !== null) {
      result.changed.push(relativePath);
      result.actions.push(`remove ${relativePath}`);
      if (!options.check && !options.dryRun) rmSync(absolute, { force: true });
    }
    return;
  }
  writeGeneratedFile(projectRoot, relativePath, next, result, options);
}

interface ManagedDirectoryOptions {
  includeFile?: (relativePath: string) => boolean;
  extraUnmanagedFiles?: string[];
}

function syncManagedDirectory(
  projectRoot: string,
  sourceDir: string,
  destinationRelative: string,
  manifestFiles: Record<string, string>,
  newManifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
  managed: ManagedDirectoryOptions = {},
): void {
  if (!existsSync(sourceDir))
    throw new FactoryError(
      "INVALID_INPUT",
      `required package asset directory is missing: ${sourceDir}`,
    );
  const destination = path.join(projectRoot, destinationRelative);
  ensureNoSymlinkPath(projectRoot, normalizeRelative(destinationRelative));
  const desired = listFilesRecursive(sourceDir).filter(
    (entry) => !managed.includeFile || managed.includeFile(entry.relativePath),
  );
  const extraUnmanaged = new Set(managed.extraUnmanagedFiles ?? []);
  const existing = listFilesRecursive(destination);

  for (const desiredFile of desired) {
    const rel = normalizeRelative(path.join(destinationRelative, desiredFile.relativePath));
    newManifestFiles[rel] = desiredFile.hash;
  }

  for (const existingFile of existing) {
    const rel = normalizeRelative(path.join(destinationRelative, existingFile.relativePath));
    const desiredFile = desired.find((entry) => entry.relativePath === existingFile.relativePath);
    const oldHash = manifestFiles[rel];
    if (desiredFile) {
      recordStaleManifestContentHash(rel, oldHash, existingFile.hash, desiredFile.hash, result);
    }
    if (!desiredFile) {
      if (extraUnmanaged.has(existingFile.relativePath)) {
        // This file is generated outside the copied tree and is checked by
        // syncManagedGeneratedFile.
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
          backupBeforeForce(projectRoot, rel, result, options);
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
      addConflict(result, `${rel} already exists and is not managed by sfactory`);
      continue;
    }
    if (existingFile.hash !== desiredFile.hash) {
      result.changed.push(rel);
      result.actions.push(`update ${rel}`);
      if (!options.check && !options.dryRun) {
        backupBeforeForce(projectRoot, rel, result, options);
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
}

function removeManagedFile(
  projectRoot: string,
  relativePath: string,
  manifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
): void {
  const rel = normalizeRelative(relativePath);
  const absolute = path.join(projectRoot, rel);
  if (!existsSync(absolute)) return;
  if (manifestFiles[rel] === undefined) return;
  const existingHash = hashContent(readFileSync(absolute));
  const oldHash = manifestFiles[rel];
  if (!options.force && oldHash && oldHash !== existingHash) {
    addConflict(result, `${rel} was modified after installation; use --force to remove it`);
    return;
  }
  if (!options.force && !oldHash) {
    addConflict(result, `${rel} exists and is not managed by sfactory`);
    return;
  }
  result.changed.push(rel);
  result.actions.push(`remove managed file ${rel}`);
  if (!options.check && !options.dryRun) {
    if (oldHash !== existingHash) backupBeforeForce(projectRoot, rel, result, options);
    rmSync(absolute, { force: true });
    removeEmptyParents(projectRoot, path.dirname(absolute));
  }
}

function removeManagedDirectory(
  projectRoot: string,
  destinationRelative: string,
  manifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
): void {
  const rel = normalizeRelative(destinationRelative);
  const destination = path.join(projectRoot, rel);
  if (!existsSync(destination)) return;
  const wasManaged = Object.keys(manifestFiles).some(
    (file) => file === rel || file.startsWith(`${rel}/`),
  );
  if (!wasManaged) return;
  const existing = listFilesRecursive(destination);
  const unmanaged: string[] = [];
  const modified: string[] = [];
  for (const file of existing) {
    const fileRel = normalizeRelative(path.join(rel, file.relativePath));
    const oldHash = manifestFiles[fileRel];
    if (!oldHash) unmanaged.push(fileRel);
    else if (oldHash !== file.hash) modified.push(fileRel);
  }
  if (!options.force && (unmanaged.length > 0 || modified.length > 0)) {
    for (const fileRel of unmanaged) {
      addConflict(result, `${fileRel} exists inside a removed factory path but is not managed`);
    }
    for (const fileRel of modified) {
      addConflict(result, `${fileRel} was modified after installation; use --force to remove it`);
    }
    return;
  }
  result.changed.push(rel);
  result.actions.push(`remove managed directory ${rel}`);
  if (!options.check && !options.dryRun) {
    if (options.force === true) {
      for (const fileRel of [...unmanaged, ...modified]) {
        backupBeforeForce(projectRoot, fileRel, result, options);
      }
    }
    rmSync(destination, { recursive: true, force: true });
    removeEmptyParents(projectRoot, path.dirname(destination));
  }
}

function recordStaleManifestContentHash(
  relativePath: string,
  recordedHash: string | undefined,
  existingHash: string,
  desiredHash: string,
  result: SyncResult,
): void {
  if (!recordedHash || recordedHash === desiredHash || existingHash !== desiredHash) return;
  const metadataPath = ".factory/manifest.json";
  if (!result.changed.includes(metadataPath)) result.changed.push(metadataPath);
  result.actions.push(`update managed manifest content hash for unchanged file ${relativePath}`);
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function desiredSkillRoots(config: FactoryConfig): string[] {
  if (!config.agents.skills) return [];
  return dedupe(config.agents.targets.flatMap((target) => AGENT_ADAPTERS[target].skillRoots));
}

function vendoredCanonicalSkillRoot(
  activeSkillRoots: string[],
  allSkillRoots: string[],
): string | undefined {
  return allSkillRoots.find((root) => activeSkillRoots.includes(root));
}

function removePreviouslyManagedNonStubSkillFiles(
  projectRoot: string,
  destination: string,
  manifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
): void {
  const normalizedDestination = normalizeRelative(destination);
  const skillMdRel = normalizeRelative(path.join(destination, "SKILL.md"));
  for (const rel of Object.keys(manifestFiles)) {
    if (rel.startsWith(`${normalizedDestination}/`) && rel !== skillMdRel) {
      removeManagedFile(projectRoot, rel, manifestFiles, result, options);
    }
  }
}

function removeNonCanonicalSkillFiles(
  projectRoot: string,
  destination: string,
  manifestFiles: Record<string, string>,
  result: SyncResult,
  options: SyncOptions,
): void {
  const normalizedDestination = normalizeRelative(destination);
  const skillMdRel = normalizeRelative(path.join(destination, "SKILL.md"));
  ensureNoSymlinkPath(projectRoot, normalizedDestination);
  removePreviouslyManagedNonStubSkillFiles(
    projectRoot,
    destination,
    manifestFiles,
    result,
    options,
  );
  for (const existingFile of listFilesRecursive(path.join(projectRoot, normalizedDestination))) {
    const rel = normalizeRelative(path.join(normalizedDestination, existingFile.relativePath));
    if (rel !== skillMdRel && manifestFiles[rel] === undefined) {
      addConflict(
        result,
        `${rel} exists inside a managed directory but is not a recognized managed file`,
      );
    }
  }
}

function hasHookTarget(config: FactoryConfig): boolean {
  return (
    config.agents.hooks &&
    config.agents.targets.some((target) => AGENT_ADAPTERS[target].supportsHooks)
  );
}

function needsContextFile(config: FactoryConfig): boolean {
  if ((config.installMode ?? "vendored") !== "linked") return true;
  if (!config.agents.hooks) return true;
  return config.agents.targets.some((target) => !AGENT_ADAPTERS[target].supportsSessionContext);
}

function renderFactoryGitignore(): string {
  return "locks/\noperation-journal.json\nworktree-state/\nissue-ownership/\nbackups/\napprovals/\nescalations/\nreviews/\naudit/\nsentinels/\nconfig.local.json\n";
}

function renderPrePush(baseBranch: string): string {
  return readAsset("templates", "pre-push").replaceAll("{{baseBranch}}", baseBranch);
}

function syncProjectInternal(projectRoot: string, options: InternalSyncOptions = {}): SyncResult {
  const result: SyncResult = { changed: [], conflicts: [], actions: [] };
  const config = options.config ?? loadBaseConfig(projectRoot);
  const manifest = loadManifest(projectRoot);
  const oldFiles = manifest?.files ?? {};
  const newFiles: Record<string, string> = {};
  const currentPackageVersion = packageVersion();
  // Content-based drift: a version-only manifest mismatch is not drift. Check
  // and dry-run modes must not require a sync after a package upgrade whose
  // managed file content is unchanged. A mutating sync opportunistically
  // refreshes the provenance stamp because the current package just verified
  // the managed tree.
  if (!options.check && !options.dryRun && manifest && manifest.version !== currentPackageVersion) {
    const metadataPath = ".factory/manifest.json";
    if (!result.changed.includes(metadataPath)) result.changed.push(metadataPath);
    result.actions.push(
      `update managed install metadata ${manifest.version} -> ${currentPackageVersion}`,
    );
  }

  syncManagedGeneratedFile(
    projectRoot,
    ".factory/.gitignore",
    renderFactoryGitignore(),
    oldFiles,
    newFiles,
    result,
    options,
  );

  const installMode = config.installMode ?? "vendored";
  if (installMode === "linked") {
    removeManagedFile(projectRoot, ".factory/config.schema.json", oldFiles, result, options);
    removeManagedFile(projectRoot, ".factory/config.local.schema.json", oldFiles, result, options);
  } else {
    syncManagedGeneratedFile(
      projectRoot,
      ".factory/config.schema.json",
      readAsset("schema", "factory-config.schema.json"),
      oldFiles,
      newFiles,
      result,
      options,
    );
    syncManagedGeneratedFile(
      projectRoot,
      ".factory/config.local.schema.json",
      readAsset("schema", "factory-config.local.schema.json"),
      oldFiles,
      newFiles,
      result,
      options,
    );
  }

  const runtimeNeeded = hasHookTarget(config);
  if (runtimeNeeded && installMode === "linked") {
    syncManagedGeneratedFile(
      projectRoot,
      ".factory/hook.mjs",
      renderLinkedHookShim(),
      oldFiles,
      newFiles,
      result,
      options,
      true,
    );
    removeManagedDirectory(projectRoot, ".factory/runtime", oldFiles, result, options);
  } else if (runtimeNeeded) {
    syncManagedDirectory(
      projectRoot,
      path.join(packageRoot(), "dist"),
      ".factory/runtime",
      oldFiles,
      newFiles,
      result,
      options,
      { includeFile: isRuntimeDistFile, extraUnmanagedFiles: ["package.json"] },
    );
    removeManagedFile(projectRoot, ".factory/hook.mjs", oldFiles, result, options);
  } else {
    removeManagedDirectory(projectRoot, ".factory/runtime", oldFiles, result, options);
    removeManagedFile(projectRoot, ".factory/hook.mjs", oldFiles, result, options);
  }

  syncPrettierIgnore(projectRoot, runtimeNeeded && installMode === "vendored", result, options);

  let renderedPackage: string | null = null;
  if (options.packageScripts) {
    const packageMerge = mergePackageJsonWithFactoryScripts(projectRoot);
    if (packageMerge) {
      renderedPackage = packageMerge.content;
      for (const conflict of packageMerge.conflicts) addConflict(result, conflict);
      for (const note of packageMerge.notes ?? []) result.actions.push(`note: ${note}`);
      if (packageMerge.changed && packageMerge.conflicts.length === 0) {
        writeGeneratedFile(projectRoot, "package.json", packageMerge.content, result, options);
      }
    }
  }
  const cliPrefix = inferCliPrefix(projectRoot, renderedPackage ?? undefined);

  const allSkillRoots = dedupe(
    Object.values(AGENT_ADAPTERS).flatMap((adapter) => adapter.skillRoots),
  );
  const activeSkillRoots = desiredSkillRoots(config);
  const canonicalVendoredSkillRoot =
    installMode === "vendored"
      ? vendoredCanonicalSkillRoot(activeSkillRoots, allSkillRoots)
      : undefined;
  for (const skill of FACTORY_SKILLS) {
    const canonicalSkillPath = canonicalVendoredSkillRoot
      ? normalizeRelative(path.join(canonicalVendoredSkillRoot, skill, "SKILL.md"))
      : "";
    for (const skillRoot of allSkillRoots) {
      const destination = path.join(skillRoot, skill);
      if (activeSkillRoots.includes(skillRoot)) {
        const skillMdRel = normalizeRelative(path.join(destination, "SKILL.md"));
        if (installMode === "linked") {
          // Drop any other previously managed files inside the skill tree so
          // migrating from vendored mode leaves only the thin stub.
          removePreviouslyManagedNonStubSkillFiles(
            projectRoot,
            destination,
            oldFiles,
            result,
            options,
          );
          syncManagedGeneratedFile(
            projectRoot,
            skillMdRel,
            renderLinkedSkillStub(skill, readAsset("skills", skill, "SKILL.md"), cliPrefix),
            oldFiles,
            newFiles,
            result,
            options,
          );
        } else if (skillRoot === canonicalVendoredSkillRoot) {
          syncManagedDirectory(
            projectRoot,
            path.join(packageRoot(), "assets", "skills", skill),
            destination,
            oldFiles,
            newFiles,
            result,
            options,
          );
        } else {
          removeNonCanonicalSkillFiles(projectRoot, destination, oldFiles, result, options);
          syncManagedGeneratedFile(
            projectRoot,
            skillMdRel,
            renderVendoredSkillReference(
              skill,
              readAsset("skills", skill, "SKILL.md"),
              canonicalSkillPath,
              cliPrefix,
            ),
            oldFiles,
            newFiles,
            result,
            options,
          );
        }
      } else {
        removeManagedDirectory(projectRoot, destination, oldFiles, result, options);
      }
    }
  }

  const windsurfSkillsEnabled = config.agents.skills && config.agents.targets.includes("windsurf");
  const geminiSkillsEnabled = config.agents.skills && config.agents.targets.includes("gemini");
  for (const skill of FACTORY_SKILLS) {
    const canonicalSkillPath = canonicalVendoredSkillRoot
      ? normalizeRelative(path.join(canonicalVendoredSkillRoot, skill, "SKILL.md"))
      : normalizeRelative(path.join(".agents", "skills", skill, "SKILL.md"));
    const workflowPath = path.join(".windsurf", "workflows", `${skill}.md`);
    if (windsurfSkillsEnabled) {
      syncManagedGeneratedFile(
        projectRoot,
        workflowPath,
        installMode === "linked"
          ? renderLinkedWindsurfWorkflow(skill, cliPrefix)
          : renderVendoredWindsurfWorkflow(skill, canonicalSkillPath, cliPrefix),
        oldFiles,
        newFiles,
        result,
        options,
      );
    } else {
      removeManagedFile(projectRoot, workflowPath, oldFiles, result, options);
    }

    const commandPath = path.join(".gemini", "commands", `${skill}.toml`);
    if (geminiSkillsEnabled) {
      syncManagedGeneratedFile(
        projectRoot,
        commandPath,
        installMode === "linked"
          ? renderLinkedGeminiCommand(skill, cliPrefix)
          : renderGeminiCommand(skill, canonicalSkillPath),
        oldFiles,
        newFiles,
        result,
        options,
      );
    } else {
      removeManagedFile(projectRoot, commandPath, oldFiles, result, options);
    }
  }

  const contextFileNeeded = needsContextFile(config);
  if (!contextFileNeeded) {
    removeManagedFile(projectRoot, ".factory/context.md", oldFiles, result, options);
  } else {
    syncManagedGeneratedFile(
      projectRoot,
      ".factory/context.md",
      renderProjectContext(
        config,
        cliPrefix,
        githubRepoArgs(projectRoot, config.provider.remote)[1],
      ),
      oldFiles,
      newFiles,
      result,
      options,
    );
  }
  syncManagedGeneratedFile(
    projectRoot,
    ".factory/policies/improvement-proposals.md",
    readAsset("policies", "improvement-proposals.md"),
    oldFiles,
    newFiles,
    result,
    options,
  );

  if (runtimeNeeded && installMode === "vendored") {
    syncManagedGeneratedFile(
      projectRoot,
      ".factory/runtime/package.json",
      `{ "type": "module", "version": "${currentPackageVersion}" }\n`,
      oldFiles,
      newFiles,
      result,
      options,
    );
  }

  const hookHashes: Record<string, string[]> = {};
  for (const target of Object.keys(AGENT_ADAPTERS) as AgentTarget[]) {
    const hookPath = AGENT_ADAPTERS[target].hookPath;
    const rendered = renderAgentHookFile(
      target,
      projectRoot,
      config.agents.hooks && config.agents.targets.includes(target),
      {
        force: options.force === true,
        installMode,
        extendedHooks: config.security.extendedHooks,
        recordedHookHashes: new Set(hookPath ? (manifest?.hooks?.[hookPath] ?? []) : []),
      },
    );
    if (rendered) {
      writeGeneratedFile(projectRoot, rendered.relativePath, rendered.content, result, options);
      if (rendered.factoryHookHashes.length > 0) {
        hookHashes[rendered.relativePath] = rendered.factoryHookHashes;
      }
    }
  }

  const agentsBody = readAsset("templates", "AGENTS.factory.md")
    .replaceAll("{{baseBranch}}", config.baseBranch)
    .replaceAll(
      "{{worktreeCommandSource}}",
      installMode === "linked"
        ? contextFileNeeded
          ? `\`.factory/context.md\` or the output of \`${cliPrefix} context\``
          : `the output of \`${cliPrefix} context\``
        : "`.factory/context.md`",
    )
    .replaceAll(
      "{{contextReadInstruction}}",
      installMode === "linked"
        ? contextFileNeeded
          ? `Read \`.factory/context.md\` or run \`${cliPrefix} context\` in the trusted primary checkout (or use the SessionStart context when present) for project-specific verification commands, high-risk paths, documentation, and maintenance notes.`
          : `Run \`${cliPrefix} context\` in the trusted primary checkout (or use the SessionStart context when present) for project-specific verification commands, high-risk paths, documentation, and maintenance notes.`
        : "Read `.factory/context.md` in the trusted primary checkout for project-specific verification commands, high-risk paths, documentation, and maintenance notes.",
    );
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  const existingAgents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : null;
  const instructionsEnabled = config.agents.instructions && config.agents.targets.length > 0;
  const nextAgents = instructionsEnabled
    ? mergeAgentsBlock(existingAgents, agentsBody)
    : removeAgentsBlock(existingAgents);
  if (nextAgents !== null) {
    writeGeneratedFile(projectRoot, "AGENTS.md", nextAgents, result, options);
  } else if (existingAgents !== null) {
    result.changed.push("AGENTS.md");
    result.actions.push("remove empty generated AGENTS.md");
    if (!options.check && !options.dryRun) rmSync(agentsPath, { force: true });
  }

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
      package: packageName(),
      version: currentPackageVersion,
      schemaVersion: 1,
      files: newFiles,
      ...(Object.keys(hookHashes).length > 0 ? { hooks: hookHashes } : {}),
    };
    writeManifest(projectRoot, nextManifest);
  }

  return result;
}

export function assertOnlyPublicOptions(
  options: object,
  allowedKeys: ReadonlySet<string>,
  operation: string,
): void {
  const unsupported = Object.keys(options).filter((key) => !allowedKeys.has(key));
  if (unsupported.length > 0) {
    throw new TypeError(
      `${operation} does not support option(s): ${unsupported.join(", ")}; public lifecycle options are limited to: ${[...allowedKeys].join(", ")}`,
    );
  }
}

const PUBLIC_SYNC_OPTION_KEYS = new Set(["check", "dryRun", "force", "packageScripts"]);

export function syncProject(projectRoot: string, options: SyncOptions = {}): SyncResult {
  assertOnlyPublicOptions(options, PUBLIC_SYNC_OPTION_KEYS, "syncProject");
  return syncProjectWithInternalOptions(projectRoot, options);
}

export function syncProjectWithInternalOptions(
  projectRoot: string,
  options: InternalSyncOptions = {},
): SyncResult {
  return withFactoryLock(projectRoot, "mutation", () => {
    getSyncTestingHooks()?.afterLockAcquired?.();
    if (!options.check && !options.dryRun && options.journalOperation === undefined) {
      assertNoInterruptedOperation(projectRoot);
    }
    let preflight: SyncResult | undefined;
    if (!options.check && !options.dryRun) {
      preflight = syncProjectInternal(projectRoot, { ...options, check: true });
      if (preflight.conflicts.length > 0) return preflight;
    }
    if (!options.check && !options.dryRun) {
      writeOperationJournal(
        projectRoot,
        options.journalOperation ?? "sync",
        preflight?.actions ?? [],
        {
          force: options.force === true,
          packageScripts: options.packageScripts === true,
          ...options.journalOperationOptions,
        },
      );
      getSyncTestingHooks()?.afterOperationJournalWritten?.();
    }
    const result = syncProjectInternal(projectRoot, options);
    const ownsJournal = (options.journalOperation ?? "sync") === "sync";
    if (!options.check && !options.dryRun && ownsJournal && result.conflicts.length === 0) {
      clearOperationJournal(projectRoot);
    }
    return result;
  });
}
