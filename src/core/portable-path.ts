import path from "node:path";
import { FactoryError } from "./errors.js";

const WINDOWS_INVALID_SEGMENT_CHARS = /[<>:"|?*]/;
const WINDOWS_RESERVED_DEVICE_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function hasAsciiControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0);
    if ((code ?? 0) < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function portablePathSegmentProblem(segment: string): string | null {
  if (WINDOWS_INVALID_SEGMENT_CHARS.test(segment) || hasAsciiControlCharacter(segment)) {
    return 'contains a character that is invalid on Windows (< > : " | ? * or ASCII control characters)';
  }
  if (segment.endsWith(" ") || segment.endsWith(".")) {
    return "ends with a space or dot, which Windows filesystems do not reliably represent";
  }
  if (WINDOWS_RESERVED_DEVICE_BASENAME.test(segment)) {
    return "uses a reserved Windows device basename";
  }
  return null;
}

export function validatePortablePathSegments(
  value: string,
  field: string,
  options: { allowParentTraversal?: boolean } = {},
): void {
  for (const segment of value.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === ".." && options.allowParentTraversal) continue;
    const problem = portablePathSegmentProblem(segment);
    if (problem) {
      throw new FactoryError(
        "INVALID_INPUT",
        `${field} contains non-portable path segment ${JSON.stringify(segment)}: ${problem}`,
      );
    }
  }
}

export function validatePortableDirectoryName(value: string, field: string): void {
  if (
    value.length === 0 ||
    value.includes("\0") ||
    value.includes("/") ||
    value.includes("\\") ||
    value === "." ||
    value === ".." ||
    /^[A-Za-z]:/.test(value)
  ) {
    throw new FactoryError("INVALID_INPUT", `${field} must render a single safe directory name`);
  }
  const problem = portablePathSegmentProblem(value);
  if (problem) {
    throw new FactoryError(
      "INVALID_INPUT",
      `${field} contains non-portable directory name ${JSON.stringify(value)}: ${problem}`,
    );
  }
}

export function normalizedCollisionKey(value: string): string {
  const separatorsNormalized = value.replaceAll("\\", "/").normalize("NFC");
  return path.posix.normalize(separatorsNormalized).toLowerCase();
}
