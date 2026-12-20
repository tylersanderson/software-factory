import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "../core/json-util.js";
import { writeFileAtomic } from "./write-files.js";
import { FactoryError } from "../core/errors.js";
import { packageName } from "../core/package-meta.js";

const PRERELEASE_IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const CANONICAL_PACKAGE_VERSION = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*)?$`,
);

export interface FactoryManifest {
  package: string;
  version: string;
  schemaVersion: 1;
  files: Record<string, string>;
  /**
   * SHA-256 hashes of the canonical generated hook entries/groups written
   * into each merged host hook file. Recorded so future sfactory versions can
   * recognize unmodified factory hook entries after the generated shape
   * changes and replace them without --force, while user-modified or
   * unrecognized entries still fail closed.
   */
  hooks?: Record<string, string[]>;
}

export function manifestPath(projectRoot: string): string {
  return path.join(projectRoot, ".factory", "manifest.json");
}

function validateManifest(parsed: unknown, filePath: string): FactoryManifest {
  if (!isRecord(parsed)) {
    throw new FactoryError(
      "MANIFEST_CORRUPT",
      `factory manifest is invalid: ${filePath} is not a JSON object; restore it from version control or rerun the last successful installer after review`,
    );
  }
  if (parsed.package !== packageName()) {
    throw new FactoryError(
      "MANIFEST_CORRUPT",
      `factory manifest is invalid: ${filePath} belongs to package ${String(parsed.package)} rather than ${packageName()}; restore it from version control or rerun the last successful installer after review`,
    );
  }
  if (typeof parsed.version !== "string" || !CANONICAL_PACKAGE_VERSION.test(parsed.version)) {
    throw new FactoryError(
      "MANIFEST_CORRUPT",
      `factory manifest is invalid: ${filePath} records non-canonical package version ${String(parsed.version)}; restore it from version control or rerun the last successful installer after review`,
    );
  }
  if (parsed.schemaVersion !== 1 || !isRecord(parsed.files)) {
    throw new FactoryError(
      "MANIFEST_CORRUPT",
      `factory manifest is invalid: ${filePath} does not match schemaVersion 1; restore it from version control or rerun the last successful installer after review`,
    );
  }
  const validRelativePath = (relativePath: string): boolean =>
    !(
      relativePath.length === 0 ||
      relativePath.includes("\0") ||
      relativePath.includes("\\") ||
      relativePath.startsWith("/") ||
      /^[A-Za-z]:/.test(relativePath) ||
      relativePath.split("/").includes("..")
    );
  const validHash = (hash: unknown): hash is string =>
    typeof hash === "string" && /^[a-f0-9]{64}$/i.test(hash);
  const files: Record<string, string> = {};
  for (const [relativePath, hash] of Object.entries(parsed.files)) {
    if (!validRelativePath(relativePath) || !validHash(hash)) {
      throw new FactoryError(
        "MANIFEST_CORRUPT",
        `factory manifest is invalid: ${filePath} contains an invalid file entry for '${relativePath}'; restore it from version control or rerun the last successful installer after review`,
      );
    }
    files[relativePath] = hash.toLowerCase();
  }
  let hooks: Record<string, string[]> | undefined;
  if (parsed.hooks !== undefined) {
    if (!isRecord(parsed.hooks)) {
      throw new FactoryError(
        "MANIFEST_CORRUPT",
        `factory manifest is invalid: ${filePath} has a non-object hooks field; restore it from version control or rerun the last successful installer after review`,
      );
    }
    hooks = {};
    for (const [relativePath, hashes] of Object.entries(parsed.hooks)) {
      if (
        !validRelativePath(relativePath) ||
        !Array.isArray(hashes) ||
        hashes.some((hash) => !validHash(hash))
      ) {
        throw new FactoryError(
          "MANIFEST_CORRUPT",
          `factory manifest is invalid: ${filePath} contains an invalid hook entry for '${relativePath}'; restore it from version control or rerun the last successful installer after review`,
        );
      }
      hooks[relativePath] = (hashes as string[]).map((hash) => hash.toLowerCase());
    }
  }
  return {
    package: parsed.package,
    version: parsed.version,
    schemaVersion: 1,
    files,
    ...(hooks ? { hooks } : {}),
  };
}

export function loadManifest(projectRoot: string): FactoryManifest | null {
  const filePath = manifestPath(projectRoot);
  if (!existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new FactoryError(
      "MANIFEST_CORRUPT",
      `factory manifest is corrupt: cannot parse ${filePath}; restore it from version control or move it aside before running sync/uninstall again`,
      { cause: error },
    );
  }
  return validateManifest(parsed, filePath);
}

export function writeManifest(projectRoot: string, manifest: FactoryManifest): void {
  writeFileAtomic(manifestPath(projectRoot), `${JSON.stringify(manifest, null, 2)}\n`);
}
