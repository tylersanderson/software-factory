import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./write-files.js";
import { FactoryError } from "../core/errors.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { processStartToken } from "../core/process-liveness.js";
import { isRecord } from "../core/json-util.js";

export interface OperationJournal {
  schemaVersion: 1;
  operation: "sync" | "uninstall" | "init";
  startedAt: string;
  pid: number;
  pidToken?: string;
  plannedActions: string[];
  operationOptions?: Record<string, unknown>;
}

export function operationJournalPath(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "operation-journal.json");
}

export function writeOperationJournal(
  projectRoot: string,
  operation: OperationJournal["operation"],
  plannedActions: string[],
  operationOptions?: Record<string, unknown>,
): void {
  const pidToken = processStartToken(process.pid);
  const journal: OperationJournal = {
    schemaVersion: 1,
    operation,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    ...(pidToken ? { pidToken } : {}),
    plannedActions,
    ...(operationOptions ? { operationOptions } : {}),
  };
  writeFileAtomic(operationJournalPath(projectRoot), `${JSON.stringify(journal, null, 2)}\n`);
}

export function clearOperationJournal(projectRoot: string): void {
  rmSync(operationJournalPath(projectRoot), { force: true });
}

export function readOperationJournal(projectRoot: string): OperationJournal | null {
  const filePath = operationJournalPath(projectRoot);
  if (!existsSync(filePath)) return null;
  let parsed: OperationJournal;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as OperationJournal;
  } catch (error) {
    throw new FactoryError(
      "JOURNAL_CORRUPT",
      `operation journal is corrupt: cannot parse ${filePath}; move it aside only after verifying no factory operation is still running`,
      { cause: error },
    );
  }
  if (
    parsed?.schemaVersion !== 1 ||
    !["sync", "uninstall", "init"].includes(parsed.operation) ||
    typeof parsed.startedAt !== "string" ||
    typeof parsed.pid !== "number" ||
    (parsed.pidToken !== undefined && typeof parsed.pidToken !== "string") ||
    !Array.isArray(parsed.plannedActions) ||
    parsed.plannedActions.some((action) => typeof action !== "string") ||
    (parsed.operationOptions !== undefined && !isRecord(parsed.operationOptions))
  ) {
    throw new FactoryError(
      "JOURNAL_CORRUPT",
      `operation journal is invalid: ${filePath} does not match schemaVersion 1; move it aside only after verifying no factory operation is still running`,
    );
  }
  return parsed;
}

export function assertNoInterruptedOperation(projectRoot: string): void {
  const journal = readOperationJournal(projectRoot);
  if (!journal) return;
  throw new FactoryError(
    "RECOVERY_REQUIRED",
    `an interrupted ${journal.operation} operation was recorded at ${journal.startedAt}; run '${inferCliPrefix(projectRoot)} recover' for inspection and recovery instead of overwriting recovery state`,
  );
}
