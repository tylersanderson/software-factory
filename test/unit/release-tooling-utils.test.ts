import { describe, expect, test } from "vitest";
import {
  evaluatePinnedNpm,
  integrityToHex,
  latestStableMajorVersion,
  parsePinnedNpm,
} from "../../scripts/release-tooling-utils.mjs";

function integrityForHex(hex: string): string {
  return `sha512-${Buffer.from(hex, "hex").toString("base64")}`;
}

const digest = "a".repeat(128);
const newerDigest = "b".repeat(128);

function packument(): Record<string, unknown> {
  return {
    "dist-tags": { latest: "12.2.3" },
    versions: {
      "12.2.2": { dist: { integrity: integrityForHex(digest) } },
      "12.2.3": { dist: { integrity: integrityForHex(newerDigest) } },
      "12.3.0-beta.1": { dist: { integrity: integrityForHex(newerDigest) } },
      "13.0.0": { dist: { integrity: integrityForHex(newerDigest) } },
    },
  };
}

describe("release npm tooling pin evaluation", () => {
  test("parses workflow npm pin constants", () => {
    expect(
      parsePinnedNpm(`env:\n  NPM_RELEASE_VERSION: "12.2.2"\n  NPM_RELEASE_SHA512: "${digest}"\n`),
    ).toEqual({ version: "12.2.2", sha512: digest });
  });

  test("converts npm base64 integrity to hex", () => {
    expect(integrityToHex(integrityForHex(digest))).toBe(digest);
  });

  test("selects latest stable version in the supported major line", () => {
    expect(latestStableMajorVersion(packument(), 12)).toBe("12.2.3");
  });

  test("reports outdated pins and digest mismatches", () => {
    expect(evaluatePinnedNpm(packument(), { version: "12.2.2", sha512: digest }, 12).state).toBe(
      "outdated",
    );
    expect(evaluatePinnedNpm(packument(), { version: "12.2.3", sha512: digest }, 12).state).toBe(
      "digest-mismatch",
    );
  });

  test("rejects pins outside the supported major line", () => {
    const result = evaluatePinnedNpm(packument(), { version: "13.0.0", sha512: newerDigest }, 12);
    expect(result.state).toBe("unsupported-major");
    expect(result.message).toMatch(/supported npm 12\.x/);
  });

  test("accepts a current digest-matched pin", () => {
    const result = evaluatePinnedNpm(packument(), { version: "12.2.3", sha512: newerDigest }, 12);
    expect(result.state).toBe("current");
    expect(result.majorNotice).toBeUndefined();
  });
});
