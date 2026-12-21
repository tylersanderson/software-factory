import { existsSync, readFileSync } from "node:fs";
import { syncProjectWithInternalOptions, type SyncResult } from "./sync-project.js";
import { uninstallProjectWithInternalOptions } from "./uninstall.js";
import { readOperationJournal, type OperationJournal } from "./journal.js";
import {
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_REF,
  configPathFor,
  validateConfig,
} from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { compareProcessIdentity } from "../core/process-liveness.js";
import { clearOperationJournal } from "./journal.js";
import { runGit } from "../core/git.js";
import { isRecord } from "../core/json-util.js";
import { backupProjectFile } from "./backup.js";
import { writeFileAtomic } from "./write-files.js";

export interface RecoverProjectOptions {
  force?: boolean;
}

export interface RecoveryResult {
  status: "none" | "recovered" | "requires-force";
  journal?: OperationJournal;
  result?: SyncResult;
  message: string;
}

function processAppearsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function restoreInitConfigIfNeeded(
  projectRoot: string,
  recordedOptions: Record<string, unknown>,
): void {
  const configPath = configPathFor(projectRoot);
  const recordedConfig = recordedOptions.config;
  if (recordedConfig === undefined) {
    if (!existsSync(configPath)) {
      throw new FactoryError(
        "RECOVERY_REQUIRED",
        `interrupted init did not record its intended config and ${configPath} is missing; rerun init manually instead of applying default configuration`,
      );
    }
    return;
  }
  if (!isRecord(recordedConfig)) {
    throw new FactoryError(
      "JOURNAL_CORRUPT",
      "operation journal is invalid: recorded init config is not an object",
    );
  }
  let serialized: string;
  try {
    const validated = validateConfig(recordedConfig);
    const schemaRef =
      validated.installMode === "linked"
        ? FACTORY_CONFIG_LINKED_SCHEMA_REF
        : FACTORY_CONFIG_SCHEMA_REF;
    serialized = `${JSON.stringify({ $schema: schemaRef, ...validated }, null, 2)}\n`;
  } catch (error) {
    throw new FactoryError(
      "JOURNAL_CORRUPT",
      `operation journal is invalid: recorded init config is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const current = existsSync(configPath) ? readFileSync(configPath, "utf8") : null;
  if (current === serialized) return;
  if (current !== null) backupProjectFile(projectRoot, ".factory/config.json");
  writeFileAtomic(configPath, serialized);
}

export function recoverProject(
  projectRoot: string,
  options: RecoverProjectOptions = {},
): RecoveryResult {
  const journal = readOperationJournal(projectRoot);
  if (!journal) {
    return { status: "none", message: "no interrupted sfactory operation was recorded" };
  }
  const ownerAlive = processAppearsAlive(journal.pid);
  const pidReused =
    ownerAlive && compareProcessIdentity(journal.pid, journal.pidToken) === "different";
  if (ownerAlive && !pidReused) {
    throw new FactoryError(
      "OPERATION_IN_PROGRESS",
      `cannot recover while the recorded ${journal.operation} process is still running (pid ${journal.pid}); wait for it to finish or stop it explicitly`,
    );
  }
  if (options.force !== true) {
    return {
      status: "requires-force",
      journal,
      message: `interrupted ${journal.operation} recorded at ${journal.startedAt}; inspect the checkout, then rerun '${inferCliPrefix(projectRoot)} recover --force' to repair it using conservative forced synchronization (modified files are backed up first)`,
    };
  }
  const recordedOptions = journal.operationOptions ?? {};
  if (journal.operation === "init") restoreInitConfigIfNeeded(projectRoot, recordedOptions);
  const result =
    journal.operation === "uninstall"
      ? uninstallProjectWithInternalOptions(projectRoot, {
          force: true,
          includeConfig: recordedOptions.includeConfig === true,
          skipInterruptedOperationCheck: true,
        })
      : syncProjectWithInternalOptions(projectRoot, {
          force: true,
          packageScripts: recordedOptions.packageScripts === true,
          installGitHook: recordedOptions.installGitHook === true,
          templates: recordedOptions.templates === true,
          journalOperation: journal.operation,
          journalOperationOptions: recordedOptions,
        });
  if (result.conflicts.length === 0) {
    if (journal.operation === "init" && recordedOptions.installGitHook === true) {
      runGit(projectRoot, ["config", "core.hooksPath", ".githooks"]);
    }
    clearOperationJournal(projectRoot);
  }
  return {
    status: result.conflicts.length === 0 ? "recovered" : "requires-force",
    journal,
    result,
    message:
      result.conflicts.length === 0
        ? `recovered interrupted ${journal.operation}`
        : `recovery for interrupted ${journal.operation} still has conflicts`,
  };
}
