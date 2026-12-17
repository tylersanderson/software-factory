export const SUPPORTED_NPM_MAJOR: number;

export interface PinnedNpm {
  version: string;
  sha512: string;
}

export function parsePinnedNpm(workflowText: string): PinnedNpm;
export function integrityToHex(integrity: string): string;
export function fetchNpmPackument(
  fetchImplementation?: typeof fetch,
): Promise<Record<string, unknown>>;
export function latestStableMajorVersion(
  packument: Record<string, unknown>,
  major?: number,
): string;
export function evaluatePinnedNpm(
  packument: Record<string, unknown>,
  pinned: PinnedNpm,
  major?: number,
): {
  state: "unsupported-major" | "missing" | "digest-mismatch" | "outdated" | "current";
  message?: string;
  latestSupported?: string;
  latestOverall?: string;
  majorNotice?: string;
};
