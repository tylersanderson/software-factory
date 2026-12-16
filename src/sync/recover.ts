import { syncProject, type SyncResult } from "./sync-project.js";
import { uninstallProject } from "./uninstall.js";
import { readOperationJournal, type OperationJournal } from "./journal.js";
import { FactoryError } from "../core/errors.js";
import { clearOperationJournal } from "./journal.js";
import { runGit } from "../core/git.js";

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

export function recoverProject(
  projectRoot: string,
  options: { force?: boolean } = {},
): RecoveryResult {
  const journal = readOperationJournal(projectRoot);
  if (!journal) {
    return { status: "none", message: "no interrupted software-factory operation was recorded" };
  }
  if (processAppearsAlive(journal.pid)) {
    throw new FactoryError(
      "OPERATION_IN_PROGRESS",
      `cannot recover while the recorded ${journal.operation} process is still running (pid ${journal.pid}); wait for it to finish or stop it explicitly`,
    );
  }
  if (options.force !== true) {
    return {
      status: "requires-force",
      journal,
      message: `interrupted ${journal.operation} recorded at ${journal.startedAt}; inspect the checkout, then rerun 'software-factory recover --force' to repair it using conservative forced synchronization (modified files are backed up first)`,
    };
  }
  const recordedOptions = journal.operationOptions ?? {};
  const result =
    journal.operation === "uninstall"
      ? uninstallProject(projectRoot, {
          force: true,
          includeConfig: recordedOptions.includeConfig === true,
          journalOperation: "uninstall",
        })
      : syncProject(projectRoot, {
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
