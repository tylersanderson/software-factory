import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  parseTarEntries,
  sha256Hex,
  validateReleaseTarball,
} from "../../scripts/release-artifact-utils.mjs";

interface TestTarEntry {
  name: string;
  content?: string;
  type?: number;
}

function tarHeader(name: string, size: number, type: number): Buffer {
  if (name.length > 99) throw new Error("test tar helper only supports short names");
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write("0000644\0", 100, 8);
  header.write("0000000\0", 108, 8);
  header.write("0000000\0", 116, 8);
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  header.write("00000000000\0", 136, 12);
  header.fill(32, 148, 156);
  header[156] = type;
  header.write("ustar\0", 257, 6);
  header.write("00", 263, 2);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return header;
}

function refreshTarChecksum(tar: Buffer, offset = 0): void {
  tar.fill(32, offset + 148, offset + 156);
  let checksum = 0;
  for (let index = 0; index < 512; index += 1) checksum += tar[offset + index] ?? 0;
  tar.write(`${checksum.toString(8).padStart(6, "0")}\0 `, offset + 148, 8);
}

function createTar(entries: TestTarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? "");
    const type = entry.type ?? 48;
    chunks.push(tarHeader(entry.name, type === 53 ? 0 : data.length, type));
    if (type !== 53) {
      chunks.push(data);
      const padding = (512 - (data.length % 512)) % 512;
      if (padding) chunks.push(Buffer.alloc(padding));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function paxRecords(records: Record<string, string>): string {
  return Object.entries(records)
    .map(([key, value]) => {
      let length = Buffer.byteLength(key) + Buffer.byteLength(value) + 4;
      let record = `${length} ${key}=${value}\n`;
      while (Buffer.byteLength(record) !== length) {
        length = Buffer.byteLength(record);
        record = `${length} ${key}=${value}\n`;
      }
      return record;
    })
    .join("");
}

function validPackageEntries(): TestTarEntry[] {
  const manifest = JSON.stringify({
    name: "sfactory",
    version: "1.2.3",
  });
  return [
    { name: "package/package.json", content: manifest },
    { name: "package/README.md", content: "readme" },
    { name: "package/LICENSE", content: "license" },
    { name: "package/SECURITY.md", content: "security" },
    { name: "package/CHANGELOG.md", content: "changelog" },
    { name: "package/dist/cli.js", content: "cli" },
    { name: "package/dist/index.js", content: "index" },
    { name: "package/dist/hooks/guard-exec.js", content: "guard" },
    { name: "package/dist/hooks/host-hook.js", content: "hook" },
    { name: "package/assets/skills/factory-run/SKILL.md", content: "skill" },
    { name: "package/assets/schema/factory-config.schema.json", content: "{}" },
    { name: "package/assets/schema/pr-merge-readiness.schema.json", content: "{}" },
  ];
}

function validTarball(extraEntries: TestTarEntry[] = []): Buffer {
  return gzipSync(createTar([...validPackageEntries(), ...extraEntries]));
}

const expected = {
  expectedName: "sfactory",
  expectedVersion: "1.2.3",
};

describe("release tarball parser and validator", () => {
  test("parses a valid npm-style package tarball", () => {
    const tarball = validTarball();
    const entries = parseTarEntries(tarball);
    expect(entries.some((entry) => entry.name === "package/package.json")).toBe(true);
    const inspection = validateReleaseTarball(tarball, expected);
    expect(inspection.packageJson.version).toBe("1.2.3");
    expect(inspection.fileCount).toBeGreaterThanOrEqual(10);
  });

  test("computes stable SHA-256 digests", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("supports GNU long names and PAX path headers", () => {
    const longName = `package/dist/${"long-path-segment-".repeat(8)}file.js`;
    const gnu = gzipSync(
      createTar([
        ...validPackageEntries(),
        { name: "gnu-long-name", content: `${longName}\0`, type: 76 },
        { name: "package/short-name", content: "long" },
      ]),
    );
    expect(parseTarEntries(gnu).some((entry) => entry.name === longName)).toBe(true);
    expect(validateReleaseTarball(gnu, expected).fileCount).toBe(13);

    const pax = gzipSync(
      createTar([
        ...validPackageEntries(),
        { name: "pax-header", content: paxRecords({ path: longName }), type: 120 },
        { name: "package/short-name", content: "pax" },
      ]),
    );
    expect(parseTarEntries(pax).some((entry) => entry.name === longName)).toBe(true);
    expect(validateReleaseTarball(pax, expected).fileCount).toBe(13);

    const unicodeName = `package/dist/é-${"unicode-path-segment-".repeat(5)}.js`;
    const unicodePax = gzipSync(
      createTar([
        ...validPackageEntries(),
        { name: "pax-header", content: paxRecords({ path: unicodeName }), type: 120 },
        { name: "package/short-name", content: "unicode pax" },
      ]),
    );
    expect(parseTarEntries(unicodePax).some((entry) => entry.name === unicodeName)).toBe(true);
    expect(validateReleaseTarball(unicodePax, expected).fileCount).toBe(13);
  });

  test("rejects malformed PAX records instead of falling back to basic names", () => {
    for (const content of ["abc", "10 path=short", "9 path=short\n", "8 =value\n"]) {
      const malformed = gzipSync(
        createTar([
          ...validPackageEntries(),
          { name: "pax-header", content, type: 120 },
          { name: "package/short-name", content: "pax" },
        ]),
      );
      expect(() => parseTarEntries(malformed)).toThrow(/malformed PAX record/);
    }
  });

  test("rejects wrong package metadata", () => {
    const entries = validPackageEntries();
    entries[0] = {
      name: "package/package.json",
      content: JSON.stringify({ name: "sfactory", version: "1.2.4" }),
    };
    expect(() => validateReleaseTarball(gzipSync(createTar(entries)), expected)).toThrow(
      /version .* does not match/,
    );
  });

  test("rejects development trees and credential-like files", () => {
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/src/index.ts", content: "src" }]),
        expected,
      ),
    ).toThrow(/development tree/);
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/.npmrc", content: "secret" }]),
        expected,
      ),
    ).toThrow(/credential-like file/);
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/.env.local", content: "secret" }]),
        expected,
      ),
    ).toThrow(/env file/);
  });

  test("rejects source maps and files outside the explicit inclusion policy", () => {
    expect(() =>
      validateReleaseTarball(
        validTarball([
          {
            name: "package/dist/index.js.map",
            content: JSON.stringify({
              version: 3,
              sources: ["index.ts"],
              sourcesContent: ["secret"],
            }),
          },
        ]),
        expected,
      ),
    ).toThrow(/non-runtime dist file/);
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/assets/skills/unreviewed/SKILL.md", content: "asset" }]),
        expected,
      ),
    ).toThrow(/explicit inclusion policy/);
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/SUPPORT.md", content: "support" }]),
        expected,
      ),
    ).toThrow(/unexpected root file/);
  });

  test("rejects corrupted tar checksums", () => {
    const tar = createTar(validPackageEntries());
    tar[0] = tar[0] === 65 ? 66 : 65;
    expect(() => parseTarEntries(gzipSync(tar))).toThrow(/checksum mismatch/);
  });

  test("rejects missing, incomplete, and non-zero trailing tar end markers", () => {
    const tar = createTar(validPackageEntries());
    expect(() => parseTarEntries(gzipSync(tar.subarray(0, tar.length - 1024)))).toThrow(
      /missing a complete end marker/,
    );
    expect(() => parseTarEntries(gzipSync(tar.subarray(0, tar.length - 512)))).toThrow(
      /incomplete tar end marker/,
    );
    const trailing = Buffer.concat([tar, Buffer.alloc(512, 1)]);
    expect(() => parseTarEntries(gzipSync(trailing))).toThrow(/trailing data/);
  });

  test("rejects invalid and base-256 tar numeric fields", () => {
    const invalid = createTar(validPackageEntries());
    invalid[124] = "8".charCodeAt(0);
    refreshTarChecksum(invalid);
    expect(() => parseTarEntries(gzipSync(invalid))).toThrow(/invalid tar octal/);

    const base256 = createTar(validPackageEntries());
    base256[124] = 0x80;
    refreshTarChecksum(base256);
    expect(() => parseTarEntries(gzipSync(base256))).toThrow(/base-256/);
  });

  test("rejects entries outside the package root and unsupported link entries", () => {
    expect(() =>
      validateReleaseTarball(validTarball([{ name: "outside.txt", content: "outside" }]), expected),
    ).toThrow(/outside package root/);
    expect(() =>
      validateReleaseTarball(
        validTarball([{ name: "package/link", type: 50, content: "" }]),
        expected,
      ),
    ).toThrow(/unsupported tar entry type/);
  });

  test("rejects traversal, empty, current-directory, and non-portable path segments", () => {
    for (const name of [
      "package/../outside.txt",
      "package//empty-segment.txt",
      "package/./dot-segment.txt",
      "package\\dist\\index.js",
      "C:/package/dist/index.js",
    ]) {
      expect(() =>
        validateReleaseTarball(validTarball([{ name, content: "unsafe" }]), expected),
      ).toThrow(/unsafe path|non-portable path|outside package root/);
    }
  });
});
