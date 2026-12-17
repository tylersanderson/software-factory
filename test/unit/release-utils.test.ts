import { describe, expect, test } from "vitest";
import {
  canonicalTagForVersion,
  compareReleaseVersions,
  distTagForVersion,
  hasDatedChangelogEntry,
  interpretCheckRuns,
  validateCanonicalTag,
  validatePackageLockVersion,
  validateRegistryVersionState,
  validateReleaseMetadata,
} from "../../scripts/release-utils.mjs";

function packageJson(version: string): { name: string; version: string } {
  return { name: "@tylersanderson/software-factory", version };
}

function packageLock(version: string): {
  name: string;
  version: string;
  packages: Record<string, { name: string; version: string }>;
} {
  return {
    name: "@tylersanderson/software-factory",
    version,
    packages: { "": { name: "@tylersanderson/software-factory", version } },
  };
}

describe("release version and tag validation", () => {
  test("requires canonical v tags", () => {
    expect(canonicalTagForVersion("1.2.3")).toBe("v1.2.3");
    expect(validateCanonicalTag("v1.2.3", "1.2.3")).toBe("v1.2.3");
    expect(() => validateCanonicalTag("1.2.3", "1.2.3")).toThrow(/canonical tag/);
    expect(() => validateCanonicalTag("v1.2.4", "1.2.3")).toThrow(/canonical tag/);
  });

  test("rejects invalid, non-canonical, and build-metadata versions", () => {
    expect(() => canonicalTagForVersion("1.2")).toThrow(/valid semver/);
    expect(() => canonicalTagForVersion("v1.2.3")).toThrow(/exact canonical form/);
    expect(() => canonicalTagForVersion(" 1.2.3")).toThrow(/exact canonical form/);
    expect(() => canonicalTagForVersion("1.2.3+build.1")).toThrow(/build metadata/);
  });

  test("derives stable and approved prerelease dist-tags", () => {
    expect(distTagForVersion("1.2.3")).toBe("latest");
    expect(distTagForVersion("1.2.3-alpha.1")).toBe("alpha");
    expect(distTagForVersion("1.2.3-beta.1")).toBe("beta");
    expect(distTagForVersion("1.2.3-rc.1")).toBe("rc");
    expect(distTagForVersion("1.2.3-next.1")).toBe("next");
    expect(() => distTagForVersion("1.2.3-candidate.1")).toThrow(/approved dist-tag/);
  });

  test("uses semver precedence including prereleases", () => {
    expect(compareReleaseVersions("1.2.3", "1.2.3-rc.1")).toBeGreaterThan(0);
    expect(compareReleaseVersions("1.2.3-alpha.2", "1.2.3-alpha.10")).toBeLessThan(0);
  });
});

describe("release metadata validation", () => {
  test("accepts consistent stable release metadata", () => {
    const result = validateReleaseMetadata({
      packageJson: packageJson("1.2.3"),
      packageLock: packageLock("1.2.3"),
      changelog: "# Changelog\n\n## 1.2.3 — 2026-12-16\n\nEntry\n",
      tagName: "v1.2.3",
      releasePrerelease: "false",
    });
    expect(result).toEqual({ version: "1.2.3", tag: "v1.2.3", distTag: "latest" });
  });

  test("rejects an unexpected package name", () => {
    expect(() =>
      validateReleaseMetadata({
        packageJson: { name: "@tylersanderson/other-package", version: "1.2.3" },
        packageLock: packageLock("1.2.3"),
        changelog: "## 1.2.3 — 2026-12-16\n",
        tagName: "v1.2.3",
        releasePrerelease: "false",
      }),
    ).toThrow(/package.json name/);
  });

  test("rejects prerelease flag mismatches", () => {
    expect(() =>
      validateReleaseMetadata({
        packageJson: packageJson("1.2.3-rc.1"),
        packageLock: packageLock("1.2.3-rc.1"),
        changelog: "## 1.2.3-rc.1 — 2026-12-16\n",
        tagName: "v1.2.3-rc.1",
        releasePrerelease: "false",
      }),
    ).toThrow(/prerelease flag/);
  });

  test("requires a dated changelog heading", () => {
    expect(hasDatedChangelogEntry("## 1.2.3 — 2026-12-16\n", "1.2.3")).toBe(true);
    expect(hasDatedChangelogEntry("## 1.2.3 — Unreleased\n", "1.2.3")).toBe(false);
    expect(hasDatedChangelogEntry("## 1.2.3 - 2026-12-16\n", "1.2.3")).toBe(false);
  });

  test("requires package-lock name and version consistency", () => {
    expect(validatePackageLockVersion(packageJson("1.2.3"), packageLock("1.2.3"))).toBe(true);
    expect(() => validatePackageLockVersion(packageJson("1.2.3"), packageLock("1.2.4"))).toThrow(
      /version must match/,
    );
  });
});

describe("registry version state validation", () => {
  test("allows a first release for an unpublished package", () => {
    expect(validateRegistryVersionState({ version: "0.1.0", versions: [], distTags: {} })).toEqual({
      version: "0.1.0",
      distTag: "latest",
    });
  });

  test("allows the first real version after npm's staged-package placeholder", () => {
    expect(
      validateRegistryVersionState({
        version: "0.1.0",
        versions: ["0.0.0-stage"],
        distTags: { latest: "0.0.0-stage" },
      }).distTag,
    ).toBe("latest");
  });

  test("allows a stable version greater than current latest", () => {
    expect(
      validateRegistryVersionState({
        version: "0.2.0",
        versions: ["0.1.0"],
        distTags: { latest: "0.1.0" },
      }).distTag,
    ).toBe("latest");
  });

  test("rejects duplicate and accidental backport versions", () => {
    expect(() =>
      validateRegistryVersionState({
        version: "0.1.0",
        versions: ["0.1.0"],
        distTags: { latest: "0.1.0" },
      }),
    ).toThrow(/already contains/);
    expect(() =>
      validateRegistryVersionState({
        version: "0.1.1",
        versions: ["0.1.0", "0.2.0"],
        distTags: { latest: "0.2.0" },
      }),
    ).toThrow(/automated backport/);
  });

  test("orders prereleases against their channel", () => {
    expect(
      validateRegistryVersionState({
        version: "0.2.0-rc.2",
        versions: ["0.2.0-rc.1"],
        distTags: { latest: "0.1.0", rc: "0.2.0-rc.1" },
      }).distTag,
    ).toBe("rc");
    expect(() =>
      validateRegistryVersionState({
        version: "0.2.0-rc.1",
        versions: ["0.2.0-rc.2"],
        distTags: { latest: "0.1.0", rc: "0.2.0-rc.2" },
      }),
    ).toThrow(/dist-tag rc/);
  });
});

describe("required CI check interpretation", () => {
  test("reports missing, pending, failed, and successful check states", () => {
    expect(interpretCheckRuns({ check_runs: [] }).state).toBe("missing");
    expect(
      interpretCheckRuns({ check_runs: [{ name: "verify-complete", status: "in_progress" }] })
        .state,
    ).toBe("pending");
    expect(
      interpretCheckRuns({
        check_runs: [{ name: "verify-complete", status: "completed", conclusion: "failure" }],
      }).state,
    ).toBe("failed");
    expect(
      interpretCheckRuns({
        check_runs: [{ name: "verify-complete", status: "completed", conclusion: "success" }],
      }).state,
    ).toBe("success");
  });

  test("uses the newest matching check run when retries exist", () => {
    const result = interpretCheckRuns({
      check_runs: [
        { id: 1, name: "verify-complete", status: "completed", conclusion: "failure" },
        { id: 2, name: "verify-complete", status: "completed", conclusion: "success" },
      ],
    });
    expect(result.state).toBe("success");
  });
});
