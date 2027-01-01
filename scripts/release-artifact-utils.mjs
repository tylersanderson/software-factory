import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { TextDecoder } from "node:util";

function readNullTerminated(buffer) {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end === -1 ? buffer.length : end).toString("utf8");
}

function parseOctal(field) {
  if (field[0] & 0x80) throw new Error("base-256 tar numeric fields are unsupported");
  const text = readNullTerminated(field).trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error(`invalid tar octal value '${text}'`);
  return Number.parseInt(text, 8);
}

function verifyHeaderChecksum(header) {
  const stored = parseOctal(header.subarray(148, 156));
  let actual = 0;
  for (let index = 0; index < 512; index += 1) {
    actual += index >= 148 && index < 156 ? 32 : header[index];
  }
  if (stored !== actual) throw new Error("tar entry checksum mismatch");
}

function parsePaxRecords(data) {
  const records = new Map();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0;
  while (offset < data.length) {
    let space = offset;
    while (space < data.length && data[space] !== 32) {
      if (data[space] < 48 || data[space] > 57) {
        throw new Error("malformed PAX record length");
      }
      space += 1;
    }
    if (space === offset || space >= data.length) throw new Error("malformed PAX record length");
    const length = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    const end = offset + length;
    if (!Number.isSafeInteger(length) || length <= space - offset + 2 || end > data.length) {
      throw new Error("malformed PAX record length");
    }
    if (data[end - 1] !== 10) throw new Error("malformed PAX record terminator");
    let record;
    try {
      record = decoder.decode(data.subarray(space + 1, end - 1));
    } catch {
      throw new Error("malformed PAX record encoding");
    }
    const equals = record.indexOf("=");
    if (equals <= 0) throw new Error("malformed PAX record key");
    records.set(record.slice(0, equals), record.slice(equals + 1));
    offset = end;
  }
  return records;
}

function isZeroBlock(block) {
  return block.every((byte) => byte === 0);
}

function entryType(typeFlag) {
  if (typeFlag === 0 || typeFlag === 48) return "file";
  if (typeFlag === 53) return "directory";
  if (typeFlag === 49) return "hardlink";
  if (typeFlag === 50) return "symlink";
  return `unsupported-${typeFlag}`;
}

export function parseTarEntries(gzipBuffer) {
  const tar = gunzipSync(gzipBuffer);
  const entries = [];
  let offset = 0;
  let gnuLongName;
  let paxPath;
  let completeEndMarker = false;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (isZeroBlock(header)) {
      if (offset + 1024 > tar.length || !isZeroBlock(tar.subarray(offset + 512, offset + 1024))) {
        throw new Error("incomplete tar end marker");
      }
      if (!tar.subarray(offset).every((byte) => byte === 0)) {
        throw new Error("non-zero trailing data after tar end marker");
      }
      completeEndMarker = true;
      break;
    }
    verifyHeaderChecksum(header);
    const size = parseOctal(header.subarray(124, 136));
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error("tar entry extends beyond archive");
    const data = tar.subarray(dataStart, dataEnd);
    const typeFlag = header[156];
    const name = readNullTerminated(header.subarray(0, 100));
    const prefix = readNullTerminated(header.subarray(345, 500));
    const basicName = prefix ? `${prefix}/${name}` : name;

    if (typeFlag === 76) {
      gnuLongName = data.toString("utf8").replace(/\0.*$/s, "");
    } else if (typeFlag === 120) {
      paxPath = parsePaxRecords(data).get("path");
    } else if (typeFlag !== 103) {
      entries.push({
        name: paxPath ?? gnuLongName ?? basicName,
        type: entryType(typeFlag),
        size,
        data,
      });
      gnuLongName = undefined;
      paxPath = undefined;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  if (!completeEndMarker) throw new Error("tar archive is missing a complete end marker");
  return entries;
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function basename(relativePath) {
  return relativePath.split("/").at(-1) ?? relativePath;
}

const expectedRootFiles = new Set([
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "CHANGELOG.md",
  "package.json",
]);
export const EXPECTED_ASSET_FILES = new Set([
  "assets/hook-shim.mjs",
  "assets/policies/improvement-proposals.md",
  "assets/schema/factory-config.local.schema.json",
  "assets/schema/factory-config.schema.json",
  "assets/schema/pr-merge-readiness.schema.json",
  "assets/schema/workflow.schema.json",
  "assets/skills/factory-review/SKILL.md",
  "assets/skills/factory-run/SKILL.md",
  "assets/skills/factory-spec/SKILL.md",
  "assets/skills/factory-triage/SKILL.md",
  "assets/skills/factory-ci-repair/SKILL.md",
  "assets/skills/factory-conflict-repair/SKILL.md",
  "assets/templates/AGENTS.factory.md",
  "assets/templates/github/ISSUE_TEMPLATE/factory-bug.yml",
  "assets/templates/github/ISSUE_TEMPLATE/factory-feature.yml",
  "assets/templates/github/ISSUE_TEMPLATE/factory-maintenance.yml",
  "assets/templates/github/PULL_REQUEST_TEMPLATE.md",
  "assets/templates/pre-push",
]);

export function validatePackagedRelativePath(relative) {
  const segments = relative.split("/");
  const base = basename(relative);
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`packaged path is unsafe: ${relative}`);
  }
  if (segments.some((segment) => segment.startsWith("."))) {
    throw new Error(`packaged artifact unexpectedly contains hidden path ${relative}`);
  }
  if (segments.length === 1) {
    if (!expectedRootFiles.has(relative)) {
      throw new Error(`packaged artifact contains unexpected root file ${relative}`);
    }
    return;
  }
  if (segments[0] === "assets") {
    if (!EXPECTED_ASSET_FILES.has(relative)) {
      throw new Error(
        `packaged artifact contains asset outside the explicit inclusion policy: ${relative}`,
      );
    }
    return;
  }
  if (segments[0] === "dist") {
    if (/\.(?:js|d\.ts)$/.test(base) && !/\.(?:test|spec)\./.test(base)) return;
    throw new Error(`packaged artifact contains non-runtime dist file ${relative}`);
  }
  throw new Error(`packaged artifact contains unexpected top-level path ${relative}`);
}

function validateEntryPath(entry) {
  if (entry.name.includes("\\") || /^[A-Za-z]:/.test(entry.name)) {
    throw new Error(`tar entry uses a non-portable path: ${entry.name}`);
  }
  const normalized = entry.type === "directory" ? entry.name.replace(/\/+$/, "") : entry.name;
  const withinRoot = normalized === "package" || normalized.startsWith("package/");
  if (!withinRoot) throw new Error(`tar entry outside package root: ${entry.name}`);
  if (
    normalized.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error(`tar entry uses an unsafe path: ${entry.name}`);
  }
}

export function validateReleaseTarball(gzipBuffer, { expectedName, expectedVersion }) {
  const entries = parseTarEntries(gzipBuffer);
  const names = new Set();
  for (const entry of entries) {
    if (names.has(entry.name)) throw new Error(`duplicate tar entry ${entry.name}`);
    names.add(entry.name);
    if (!["file", "directory"].includes(entry.type)) {
      throw new Error(`unsupported tar entry type ${entry.type} for ${entry.name}`);
    }
    validateEntryPath(entry);
  }

  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifest = byName.get("package/package.json");
  if (!manifest || manifest.type !== "file")
    throw new Error("tarball is missing package/package.json");
  const packageJson = JSON.parse(manifest.data.toString("utf8"));
  if (packageJson.name !== expectedName) {
    throw new Error(`tarball package name ${packageJson.name} does not match ${expectedName}`);
  }
  if (packageJson.version !== expectedVersion) {
    throw new Error(
      `tarball package version ${packageJson.version} does not match ${expectedVersion}`,
    );
  }
  if (packageJson.dependencies && Object.keys(packageJson.dependencies).length > 0) {
    throw new Error("tarball package unexpectedly has runtime dependencies");
  }

  for (const required of [
    "package/README.md",
    "package/LICENSE",
    "package/SECURITY.md",
    "package/CHANGELOG.md",
    "package/dist/cli.js",
    "package/dist/index.js",
    "package/dist/hooks/host-hook.js",
    "package/assets/skills/factory-run/SKILL.md",
    "package/assets/schema/factory-config.schema.json",
    "package/assets/schema/pr-merge-readiness.schema.json",
  ]) {
    if (!byName.has(required)) throw new Error(`tarball is missing ${required}`);
  }

  const forbiddenTopLevel = new Set(["test", "examples", ".github", "src", "docs"]);
  const forbiddenCredentialNames = new Set([
    ".npmrc",
    ".netrc",
    "id_rsa",
    "id_ed25519",
    "package-lock.json",
  ]);
  for (const entry of entries) {
    if (entry.type !== "file") continue;
    const relative = entry.name.slice("package/".length);
    const segments = relative.split("/");
    const base = basename(relative).toLowerCase();
    if (forbiddenTopLevel.has(segments[0].toLowerCase())) {
      throw new Error(`tarball unexpectedly contains development tree ${relative}`);
    }
    if (/^\.env(?:\.|$)/.test(base)) {
      throw new Error(`tarball unexpectedly contains env file ${relative}`);
    }
    if (forbiddenCredentialNames.has(base) || /\.(?:pem|p12|pfx|key)$/i.test(base)) {
      throw new Error(`tarball unexpectedly contains credential-like file ${relative}`);
    }
    validatePackagedRelativePath(relative);
  }

  return {
    packageJson,
    entries,
    fileCount: entries.filter((entry) => entry.type === "file").length,
  };
}

export function inspectReleaseArtifactFile(filePath, expected) {
  const buffer = readFileSync(filePath);
  return {
    buffer,
    sha256: sha256Hex(buffer),
    size: buffer.length,
    inspection: validateReleaseTarball(buffer, expected),
  };
}
