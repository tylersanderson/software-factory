import { existsSync, readFileSync } from "node:fs";
import { configPathFor, FACTORY_CONFIG_SCHEMA_REF, loadBaseConfig } from "../core/config.js";
import { FactoryError } from "../core/errors.js";
import { isRecord } from "../core/json-util.js";
import { backupProjectFile } from "../sync/backup.js";
import { writeFileAtomic } from "../sync/write-files.js";
import { linkedSchemaRefFor } from "./schema-resolution.js";

export interface SchemaReferenceFixResult {
  changed: boolean;
  schemaRef: string;
  backupPath?: string;
}

/**
 * Updates the user-owned `$schema` field after an installMode transition.
 * This is deliberately behind an explicit sync flag because config.json is
 * project-owned rather than factory-managed content.
 */
export function fixConfigSchemaReference(
  projectRoot: string,
  options: { dryRun?: boolean } = {},
): SchemaReferenceFixResult {
  const configPath = configPathFor(projectRoot);
  if (!existsSync(configPath)) {
    throw new FactoryError("CONFIG_INVALID", `cannot fix schema reference; missing ${configPath}`);
  }
  const config = loadBaseConfig(projectRoot);
  const schemaRef =
    config.installMode === "linked" ? linkedSchemaRefFor(projectRoot) : FACTORY_CONFIG_SCHEMA_REF;
  const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new FactoryError(
      "CONFIG_INVALID",
      `cannot fix schema reference in non-object ${configPath}`,
    );
  }
  if (parsed.$schema === schemaRef) return { changed: false, schemaRef };
  if (options.dryRun === true) return { changed: true, schemaRef };
  const backupPath = backupProjectFile(projectRoot, ".factory/config.json") ?? undefined;
  parsed.$schema = schemaRef;
  writeFileAtomic(configPath, `${JSON.stringify(parsed, null, 2)}\n`);
  return { changed: true, schemaRef, ...(backupPath ? { backupPath } : {}) };
}
