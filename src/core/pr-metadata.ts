import { isRecord } from "./json-util.js";
import { runCommand } from "./git.js";
import { githubApiArgs } from "./github.js";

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
  files: PrChangedFile[];
  filesIncomplete: boolean;
  changedFiles?: number;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw new Error(`missing ${field}`);
  return value;
}

function requireOid(value: unknown, field: string): string {
  const oid = requireString(value, field);
  if (!/^[0-9a-f]{40}$/i.test(oid))
    throw new Error(`invalid ${field}: expected a 40-character commit SHA`);
  return oid.toLowerCase();
}

function parseFile(value: unknown): PrChangedFile {
  if (!isRecord(value)) throw new Error("invalid changed-file entry");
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

function ghApiJson(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
  failureContext: string,
): unknown {
  const args = githubApiArgs(primaryRoot, remote, endpointSuffix);
  if (!args)
    throw new Error(`unable to resolve a safe GitHub repository target for ${failureContext}`);
  const result = runCommand("gh", ["api", ...args], primaryRoot, { allowFailure: true });
  if (!result.ok || !result.stdout.trim()) {
    throw new Error(`unable to load ${failureContext} through the GitHub API`);
  }
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    throw new Error(`unable to parse ${failureContext} returned by the GitHub API`, {
      cause: error,
    });
  }
}

export function fetchPrMetadata(primaryRoot: string, prNumber: number, remote: string): PrMetadata {
  const raw = ghApiJson(
    primaryRoot,
    remote,
    `pulls/${prNumber}`,
    `required PR #${prNumber} metadata`,
  );
  if (!isRecord(raw)) throw new Error(`invalid PR #${prNumber} metadata shape`);
  const head = isRecord(raw.head) ? raw.head : {};
  const base = isRecord(raw.base) ? raw.base : {};
  const user = isRecord(raw.user) ? raw.user : {};
  const metadataBase = {
    number: prNumber,
    title: typeof raw.title === "string" ? raw.title : "",
    headRefName: requireString(head.ref, "PR head ref"),
    headRefOid: requireOid(head.sha, "PR head SHA"),
    baseRefName: requireString(base.ref, "PR base ref"),
    baseRefOid: requireOid(base.sha, "PR base SHA"),
    ...(typeof user.login === "string" ? { authorLogin: user.login } : {}),
    ...(typeof raw.changed_files === "number" ? { changedFiles: raw.changed_files } : {}),
  };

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
    if (!Array.isArray(rawPage)) throw new Error(`invalid changed-file list for PR #${prNumber}`);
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
