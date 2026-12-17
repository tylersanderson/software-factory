export interface TarEntry {
  name: string;
  type: string;
  size: number;
  data: Buffer;
}

export interface ReleaseTarballInspection {
  packageJson: { name: string; version: string; dependencies?: Record<string, string> };
  entries: TarEntry[];
  fileCount: number;
}

export function parseTarEntries(gzipBuffer: Buffer): TarEntry[];
export function sha256Hex(buffer: Buffer): string;
export const EXPECTED_ASSET_FILES: Set<string>;
export function validatePackagedRelativePath(relative: string): void;
export function validateReleaseTarball(
  gzipBuffer: Buffer,
  expected: { expectedName: string; expectedVersion: string },
): ReleaseTarballInspection;
export function inspectReleaseArtifactFile(
  filePath: string,
  expected: { expectedName: string; expectedVersion: string },
): {
  buffer: Buffer;
  sha256: string;
  size: number;
  inspection: ReleaseTarballInspection;
};
