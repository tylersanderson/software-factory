import { isRecord } from "./json-util.js";
import { isCommitOid } from "./oid.js";
import { ghApiJson } from "./github-cli.js";
import { FactoryError } from "./errors.js";
import { extractClosingIssueNumbers } from "./pr-linkage.js";

export interface PrChangedFile {
  filename: string;
  previousFilename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  changes?: number;
}

export interface PrMetadata {
  number: number;
  title: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  baseRefOid: string;
  authorLogin?: string;
  state?: string;
  body?: string;
  merged: boolean;
  mergedAt?: string;
  files: PrChangedFile[];
  filesIncomplete: boolean;
  changedFiles?: number;
  closingIssues?: number[];
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value)
    throw new FactoryError("GITHUB_API_ERROR", `missing ${field}`);
  return value;
}

function requireOid(value: unknown, field: string): string {
  const oid = requireString(value, field);
  if (!isCommitOid(oid))
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `invalid ${field}: expected a 40-character commit SHA`,
    );
  return oid.toLowerCase();
}

function parseFile(value: unknown): PrChangedFile {
  if (!isRecord(value)) throw new FactoryError("GITHUB_API_ERROR", "invalid changed-file entry");
  const file: PrChangedFile = {
    filename: requireString(value.filename, "changed-file filename"),
  };
  if (typeof value.previous_filename === "string" && value.previous_filename) {
    file.previousFilename = value.previous_filename;
  }
  if (typeof value.status === "string") file.status = value.status;
  for (const key of ["additions", "deletions", "changes"] as const) {
    if (typeof value[key] === "number") file[key] = value[key];
  }
  return file;
}

export type PrHeadMetadata = Omit<PrMetadata, "files" | "filesIncomplete">;

function parsePrMetadataBase(raw: unknown, prNumber: number): PrHeadMetadata {
  if (!isRecord(raw))
    throw new FactoryError("GITHUB_API_ERROR", `invalid PR #${prNumber} metadata shape`);
  const head = isRecord(raw.head) ? raw.head : {};
  const base = isRecord(raw.base) ? raw.base : {};
  const user = isRecord(raw.user) ? raw.user : {};
  const mergedAt = typeof raw.merged_at === "string" && raw.merged_at ? raw.merged_at : undefined;
  return {
    number: prNumber,
    title: typeof raw.title === "string" ? raw.title : "",
    headRefName: requireString(head.ref, "PR head ref"),
    headRefOid: requireOid(head.sha, "PR head SHA"),
    baseRefName: requireString(base.ref, "PR base ref"),
    baseRefOid: requireOid(base.sha, "PR base SHA"),
    merged: raw.merged === true || (raw.merged === undefined && mergedAt !== undefined),
    ...(typeof raw.state === "string" ? { state: raw.state } : {}),
    ...(typeof raw.body === "string" ? { body: raw.body } : {}),
    closingIssues: extractClosingIssueNumbers(typeof raw.body === "string" ? raw.body : ""),
    ...(mergedAt ? { mergedAt } : {}),
    ...(typeof user.login === "string" ? { authorLogin: user.login } : {}),
    ...(typeof raw.changed_files === "number" ? { changedFiles: raw.changed_files } : {}),
  };
}

export function fetchPrHeadMetadata(
  primaryRoot: string,
  prNumber: number,
  remote: string,
): PrHeadMetadata {
  const raw = ghApiJson(
    primaryRoot,
    remote,
    `pulls/${prNumber}`,
    `required PR #${prNumber} metadata`,
  );
  return parsePrMetadataBase(raw, prNumber);
}

export function fetchPrMetadata(primaryRoot: string, prNumber: number, remote: string): PrMetadata {
  const metadataBase = fetchPrHeadMetadata(primaryRoot, prNumber, remote);
  const files: PrChangedFile[] = [];
  const maxPages = 100;
  let filesIncomplete = false;
  for (let page = 1; page <= maxPages; page++) {
    const rawPage = ghApiJson(
      primaryRoot,
      remote,
      `pulls/${prNumber}/files?per_page=100&page=${page}`,
      `changed files for PR #${prNumber}`,
    );
    if (!Array.isArray(rawPage))
      throw new FactoryError("GITHUB_API_ERROR", `invalid changed-file list for PR #${prNumber}`);
    files.push(...rawPage.map(parseFile));
    if (rawPage.length < 100) break;
    if (page === maxPages) filesIncomplete = true;
  }
  if (metadataBase.changedFiles !== undefined && metadataBase.changedFiles !== files.length) {
    filesIncomplete = true;
  }
  return { ...metadataBase, files, filesIncomplete };
}

export function prMetadataPaths(metadata: PrMetadata): string[] {
  return [
    ...new Set(
      metadata.files.flatMap((file) =>
        file.previousFilename ? [file.filename, file.previousFilename] : [file.filename],
      ),
    ),
  ];
}
