import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  canonicalTagForVersion,
  compareReleaseVersions,
  distTagForVersion,
  hasDatedChangelogEntry,
  interpretCheckRuns,
  validateCanonicalTag,
  validateChangelogForPreflight,
  validateChangelogForRelease,
  validateChangelogStructure,
  validatePackageLockVersion,
  validateRegistryVersionState,
  validateReleaseMetadata,
  validateReleaseNotesConsistency,
  validateVersionedDocumentationContent,
} from "../../scripts/release-utils.mjs";

function datedChangelog(version: string, date = "2026-12-16", section = "Added"): string {
  return `# Changelog\n\n## ${version} — ${date}\n\n### ${section}\n\n- release entry\n`;
}

function releaseBody(version: string, sections = ["Added"]): string {
  return `Release v${version}\n\n${sections.map((name) => `## ${name}\n\n- release note`).join("\n\n")}\n`;
}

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
      changelog: datedChangelog("1.2.3"),
      tagName: "v1.2.3",
      releasePrerelease: "false",
    });
    expect(result).toEqual({ version: "1.2.3", tag: "v1.2.3", distTag: "latest" });
  });

  test("accepts consistent GitHub release notes when supplied", () => {
    const result = validateReleaseMetadata({
      packageJson: packageJson("1.2.3"),
      packageLock: packageLock("1.2.3"),
      changelog: datedChangelog("1.2.3"),
      tagName: "v1.2.3",
      releasePrerelease: "false",
      releaseBody: releaseBody("1.2.3"),
    });
    expect(result.version).toBe("1.2.3");
  });

  test("rejects inconsistent GitHub release notes when supplied", () => {
    expect(() =>
      validateReleaseMetadata({
        packageJson: packageJson("1.2.3"),
        packageLock: packageLock("1.2.3"),
        changelog: datedChangelog("1.2.3"),
        tagName: "v1.2.3",
        releasePrerelease: "false",
        releaseBody: "unrelated notes",
      }),
    ).toThrow(/must mention/);
  });

  test("rejects an unexpected package name", () => {
    expect(() =>
      validateReleaseMetadata({
        packageJson: { name: "@tylersanderson/other-package", version: "1.2.3" },
        packageLock: packageLock("1.2.3"),
        changelog: datedChangelog("1.2.3"),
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
        changelog: datedChangelog("1.2.3-rc.1"),
        tagName: "v1.2.3-rc.1",
        releasePrerelease: "false",
      }),
    ).toThrow(/prerelease flag/);
  });

  test("requires a dated changelog heading", () => {
    expect(hasDatedChangelogEntry(datedChangelog("1.2.3"), "1.2.3")).toBe(true);
    expect(hasDatedChangelogEntry("## 1.2.3 — Unreleased\n\n### Added\n\n- entry\n", "1.2.3")).toBe(
      false,
    );
    expect(hasDatedChangelogEntry("## 1.2.3 - 2026-12-16\n", "1.2.3")).toBe(false);
    const mixed = `## 1.3.0 — Unreleased\n\n### Added\n\n- pending\n\n## 1.2.3 — 2026-12-16\n\n### Added\n\n- release\n`;
    expect(() => validateChangelogForRelease(mixed, "1.2.3")).toThrow(
      /must not contain an Unreleased entry/,
    );
  });

  test("requires package-lock name and version consistency", () => {
    expect(validatePackageLockVersion(packageJson("1.2.3"), packageLock("1.2.3"))).toBe(true);
    expect(() => validatePackageLockVersion(packageJson("1.2.3"), packageLock("1.2.4"))).toThrow(
      /version must match/,
    );
  });
});

describe("changelog structure validation", () => {
  test("accepts unreleased development entries followed by descending dated entries", () => {
    const changelog = `# Changelog\n\n## 1.3.0 — Unreleased\n\n### Changed\n\n- pending\n\n## 1.2.3 — 2026-12-16\n\n### Fixed\n\n- fixed\n\n## 1.2.2 — 2026-12-01\n\n### Added\n\n- added\n`;
    const entries = validateChangelogStructure(changelog);
    expect(entries.map((entry) => entry.version)).toEqual(["1.3.0", "1.2.3", "1.2.2"]);
    expect(validateChangelogForPreflight(changelog, "1.3.0").unreleased).toBe(true);
  });

  test("rejects invalid calendar dates", () => {
    expect(() => validateChangelogStructure(datedChangelog("1.2.3", "2026-02-30"))).toThrow(
      /real calendar date/,
    );
  });

  test("rejects duplicate versions and wrong descending order", () => {
    const duplicate = `${datedChangelog("1.2.3")}\n## 1.2.3 — 2026-12-17\n\n### Fixed\n\n- again\n`;
    expect(() => validateChangelogStructure(duplicate)).toThrow(/duplicate changelog version/);
    const ascending = `# Changelog\n\n## 1.2.2 — 2026-12-01\n\n### Added\n\n- old\n\n## 1.2.3 — 2026-12-16\n\n### Fixed\n\n- new\n`;
    expect(() => validateChangelogStructure(ascending)).toThrow(/descending semver order/);
  });

  test("rejects empty entries, empty sections, and unrecognized sections", () => {
    expect(() => validateChangelogStructure("## 1.2.3 — 2026-12-16\n\n### Added\n")).toThrow(
      /section 'Added' is empty/,
    );
    expect(() => validateChangelogStructure("## 1.2.3 — 2026-12-16\n\n prose only \n")).toThrow(
      /at least one recognized/,
    );
    expect(() =>
      validateChangelogStructure("## 1.2.3 — 2026-12-16\n\n### Misc\n\n- item\n"),
    ).toThrow(/unrecognized changelog section/);
  });

  test("rejects duplicate and out-of-order sections", () => {
    const outOfOrder = `## 1.2.3 — 2026-12-16

### Added

- added

### Security

- security
`;
    expect(() => validateChangelogStructure(outOfOrder)).toThrow(/canonical order/);
    const duplicate = `## 1.2.3 — 2026-12-16

### Added

- added

### Added

- again
`;
    expect(() => validateChangelogStructure(duplicate)).toThrow(/duplicate changelog section/);
  });

  test("continues structural validation after a malformed semver heading", () => {
    const malformed = `## nope — 2026-12-16

### Added

- bad

## 1.2.3 — 2026-12-15

### Added

- good
`;
    expect(() => validateChangelogStructure(malformed)).toThrow(/not valid semver/);
  });

  test("requires migration notes when a breaking section exists", () => {
    expect(() =>
      validateChangelogStructure(datedChangelog("1.2.3", "2026-12-16", "Breaking")),
    ).toThrow(/Breaking section requires a Migration required/);
  });

  test("rejects malformed headings, misplaced unreleased entries, and missing release entries", () => {
    expect(() =>
      validateChangelogStructure("## 1.2.3 - 2026-12-16\n\n### Added\n\n- item\n"),
    ).toThrow(/version headings must use exactly/);
    const misplaced = `${datedChangelog("1.2.3")}\n## 1.3.0 — Unreleased\n\n### Added\n\n- item\n`;
    expect(() => validateChangelogStructure(misplaced)).toThrow(/only as the first/);
    expect(() => validateChangelogForRelease(datedChangelog("1.2.3"), "1.2.4")).toThrow(
      /must contain an entry/,
    );
    expect(() =>
      validateChangelogForRelease("## 1.2.3 — Unreleased\n\n### Added\n\n- item\n", "1.2.3"),
    ).toThrow(/must be dated/);
  });
});

describe("release notes consistency", () => {
  test("accepts matching version mentions and flexible markdown heading levels", () => {
    const changelog = datedChangelog("1.2.3");
    expect(
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: releaseBody("1.2.3", ["Added"]),
      }),
    ).toBe(true);
    expect(
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: releaseBody("1.2.3", ["Added"]).replace("## Added", "### Added"),
      }),
    ).toBe(true);
    expect(
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "Release v1.2.3.\n\n## Added\n\n- x\n",
      }),
    ).toBe(true);
  });

  test("rejects empty notes, missing version mentions, and missing changelog-section headings", () => {
    const changelog = datedChangelog("1.2.3");
    expect(() =>
      validateReleaseNotesConsistency({ version: "1.2.3", changelog, releaseBody: "  \n" }),
    ).toThrow(/non-empty/);
    expect(() =>
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "## Added\n\n- x",
      }),
    ).toThrow(/must mention/);
    expect(() =>
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "Release v1.2.30\n\n## Added\n\n- x",
      }),
    ).toThrow(/must mention/);
    expect(() =>
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "Release v1.2.3.4\n\n## Added\n\n- x",
      }),
    ).toThrow(/must mention/);
    expect(() =>
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "Release v1.2.3\n\n#### Added\n\n- x",
      }),
    ).toThrow(/changelog sections: Added/);
    expect(() =>
      validateReleaseNotesConsistency({
        version: "1.2.3",
        changelog,
        releaseBody: "Release v1.2.3\n\n## Summary\n\n- x",
      }),
    ).toThrow(/changelog sections: Added/);
  });
});

describe("versioned documentation content validation", () => {
  function files(version = "1.2.3"): Record<string, string> {
    const pkg = `@tylersanderson/software-factory@${version}`;
    const schema = `https://raw.githubusercontent.com/tylersanderson/software-factory/v${version}/assets/schema/factory-config.schema.json`;
    return {
      "README.md": `${pkg}\n"$schema": "${schema}"\n`,
      "docs/migration.md": `install ${pkg}\n`,
      "examples/node-project/factory.config.json": `{ "$schema": "${schema}" }`,
    };
  }

  test("accepts exact positive package and schema references", () => {
    expect(validateVersionedDocumentationContent({ version: "1.2.3", files: files() })).toBe(true);
  });

  test("rejects missing positive README, migration, and example references", () => {
    const input = files();
    input["README.md"] = "";
    input["docs/migration.md"] = "";
    input["examples/node-project/factory.config.json"] = "{}";
    expect(() => validateVersionedDocumentationContent({ version: "1.2.3", files: input })).toThrow(
      /README\.md must contain exact package reference[\s\S]*docs\/migration\.md must contain exact package reference[\s\S]*examples\/node-project\/factory\.config\.json must contain exact schema reference/,
    );
  });

  test("rejects stale version references as a second layer", () => {
    const input = files();
    input["README.md"] += "\n@tylersanderson/software-factory@1.2.2\n";
    expect(() => validateVersionedDocumentationContent({ version: "1.2.3", files: input })).toThrow(
      /stale version reference README\.md: 1\.2\.2/,
    );
  });

  test("accepts exact prerelease references before sentence punctuation", () => {
    const version = "1.2.3-rc.1";
    const input = files(version);
    const packageReference = `@tylersanderson/software-factory@${version}`;
    input["README.md"] = input["README.md"]!.replace(packageReference, `${packageReference}.`);
    expect(validateVersionedDocumentationContent({ version, files: input })).toBe(true);
  });

  test("rejects build metadata and longer prerelease references instead of matching prefixes", () => {
    const input = files();
    input["README.md"] +=
      "\n@tylersanderson/software-factory@1.2.3+build.1\n@tylersanderson/software-factory@1.2.3-rc.10\n";
    expect(() => validateVersionedDocumentationContent({ version: "1.2.3", files: input })).toThrow(
      /stale version reference README\.md: 1\.2\.3\+build\.1[\s\S]*stale version reference README\.md: 1\.2\.3-rc\.10/,
    );
  });
});

describe("release preflight", () => {
  test("validates the repository without tag, network, registry, or CI state", () => {
    const output = execFileSync("node", ["scripts/validate-release.mjs", "--preflight"], {
      encoding: "utf8",
    });
    const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    expect(JSON.parse(output)).toEqual({ mode: "preflight", version: packageJson.version });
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
