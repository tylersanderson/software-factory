export const PACKAGE_NAME: "@tylersanderson/software-factory";
export const REQUIRED_CHECK_NAME: string;
export const PRERELEASE_CHANNELS: Set<string>;
export const CHANGELOG_SECTIONS: string[];

export interface ChangelogSectionEntry {
  name: string;
  line: number;
  body: string;
}

export interface ChangelogEntry {
  version: string;
  date: string | null;
  unreleased: boolean;
  rawHeading: string;
  line: number;
  body: string;
  sections: ChangelogSectionEntry[];
  malformedHeading: boolean;
}

export interface ReleaseMetadataResult {
  version: string;
  tag: string;
  distTag: string;
}

export interface RegistryVersionStateInput {
  version: string;
  versions?: string[] | string;
  distTags?: Record<string, string>;
}

export interface RegistryVersionStateResult {
  version: string;
  distTag: string;
}

export interface CheckRunInterpretation {
  state: "missing" | "pending" | "success" | "failed";
  checkName: string;
  run?: Record<string, unknown>;
}

export function parseReleaseVersion(version: unknown): string;
export function canonicalTagForVersion(version: unknown): string;
export function validateCanonicalTag(tagName: unknown, version: unknown): string;
export function isPrereleaseVersion(version: unknown): boolean;
export function distTagForVersion(version: unknown): string;
export function parseReleasePrereleaseFlag(value: unknown): boolean;
export function hasDatedChangelogEntry(changelog: string, version: unknown): boolean;
export function parseChangelogEntries(changelog: string): ChangelogEntry[];
export function validateChangelogStructure(changelog: string): ChangelogEntry[];
export function validateChangelogForRelease(changelog: string, version: unknown): ChangelogEntry;
export function validateChangelogForPreflight(changelog: string, version: unknown): ChangelogEntry;
export function validateReleaseNotesConsistency(input: {
  version: unknown;
  changelog: string;
  releaseBody: string;
}): true;
export function validateVersionedDocumentationContent(input: {
  version: unknown;
  files: Record<string, string>;
}): true;
export function validatePackageLockVersion(
  packageJson: { name: string; version: string },
  packageLock: {
    name?: string;
    version?: string;
    packages?: Record<string, { name?: string; version?: string }>;
  },
): true;
export function validateReleaseMetadata(input: {
  packageJson: { name: string; version: string };
  packageLock: {
    name?: string;
    version?: string;
    packages?: Record<string, { name?: string; version?: string }>;
  };
  changelog: string;
  tagName: unknown;
  releasePrerelease: unknown;
  releaseBody?: string;
}): ReleaseMetadataResult;
export function validateRegistryVersionState(
  input: RegistryVersionStateInput,
): RegistryVersionStateResult;
export function interpretCheckRuns(
  payload: { check_runs?: Array<Record<string, unknown>> },
  checkName?: string,
): CheckRunInterpretation;
export function compareReleaseVersions(left: unknown, right: unknown): number;
