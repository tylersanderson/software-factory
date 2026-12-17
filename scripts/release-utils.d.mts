export const PACKAGE_NAME: "@tylersanderson/software-factory";
export const REQUIRED_CHECK_NAME: string;
export const PRERELEASE_CHANNELS: Set<string>;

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
}): ReleaseMetadataResult;
export function validateRegistryVersionState(
  input: RegistryVersionStateInput,
): RegistryVersionStateResult;
export function interpretCheckRuns(
  payload: { check_runs?: Array<Record<string, unknown>> },
  checkName?: string,
): CheckRunInterpretation;
export function compareReleaseVersions(left: unknown, right: unknown): number;
