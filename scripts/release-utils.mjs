import semver from "semver";

export const PACKAGE_NAME = "@tylersanderson/software-factory";
export const REQUIRED_CHECK_NAME = "verify-complete";
export const PRERELEASE_CHANNELS = new Set(["alpha", "beta", "rc", "next"]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseReleaseVersion(version) {
  const parsed = typeof version === "string" ? semver.parse(version) : null;
  if (!parsed) {
    throw new Error(
      `package version '${String(version)}' is not valid semver in exact canonical form`,
    );
  }
  if (parsed.build.length > 0) {
    throw new Error(`package version '${version}' must not use semver build metadata`);
  }
  if (semver.valid(version) !== version) {
    throw new Error(`package version '${version}' is not valid semver in exact canonical form`);
  }
  return parsed.version;
}

export function canonicalTagForVersion(version) {
  return `v${parseReleaseVersion(version)}`;
}

export function validateCanonicalTag(tagName, version) {
  const expected = canonicalTagForVersion(version);
  if (tagName !== expected) {
    throw new Error(
      `release tag '${String(tagName)}' must exactly match canonical tag '${expected}'`,
    );
  }
  return expected;
}

export function isPrereleaseVersion(version) {
  return semver.prerelease(parseReleaseVersion(version)) !== null;
}

export function distTagForVersion(version) {
  const parsed = parseReleaseVersion(version);
  const prerelease = semver.prerelease(parsed);
  if (!prerelease) return "latest";
  const channel = String(prerelease[0]);
  if (!PRERELEASE_CHANNELS.has(channel)) {
    throw new Error(
      `prerelease version '${parsed}' must use one of the approved dist-tag channels: ${[...PRERELEASE_CHANNELS].join(", ")}`,
    );
  }
  return channel;
}

export function parseReleasePrereleaseFlag(value) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new Error(`release prerelease flag '${String(value)}' must be true or false`);
}

export function hasDatedChangelogEntry(changelog, version) {
  const parsed = parseReleaseVersion(version);
  const pattern = new RegExp(`^## ${escapeRegExp(parsed)} — \\d{4}-\\d{2}-\\d{2}\\s*$`, "m");
  return pattern.test(changelog);
}

export function validatePackageLockVersion(packageJson, packageLock) {
  const version = parseReleaseVersion(packageJson.version);
  if (packageLock.version !== version || packageLock.packages?.[""]?.version !== version) {
    throw new Error(`package-lock.json version must match package.json version ${version}`);
  }
  if (
    packageLock.name !== packageJson.name ||
    packageLock.packages?.[""]?.name !== packageJson.name
  ) {
    throw new Error(`package-lock.json name must match package.json name ${packageJson.name}`);
  }
  return true;
}

export function validateReleaseMetadata({
  packageJson,
  packageLock,
  changelog,
  tagName,
  releasePrerelease,
}) {
  if (packageJson.name !== PACKAGE_NAME) {
    throw new Error(`package.json name must be ${PACKAGE_NAME}`);
  }
  const version = parseReleaseVersion(packageJson.version);
  const tag = validateCanonicalTag(tagName, version);
  const distTag = distTagForVersion(version);
  const prereleaseFlag = parseReleasePrereleaseFlag(releasePrerelease);
  if (prereleaseFlag !== isPrereleaseVersion(version)) {
    throw new Error(
      `GitHub release prerelease flag (${String(releasePrerelease)}) does not match version ${version}`,
    );
  }
  validatePackageLockVersion(packageJson, packageLock);
  if (!hasDatedChangelogEntry(changelog, version)) {
    throw new Error(
      `CHANGELOG.md must contain a dated heading exactly like '## ${version} — YYYY-MM-DD'`,
    );
  }
  return { version, tag, distTag };
}

function normalizeVersions(value) {
  if (!value) return [];
  return Array.isArray(value)
    ? value.filter((item) => semver.valid(item))
    : [value].filter((item) => semver.valid(item));
}

export function validateRegistryVersionState({ version, versions, distTags }) {
  const candidate = parseReleaseVersion(version);
  const distTag = distTagForVersion(candidate);
  const publishedVersions = normalizeVersions(versions);
  if (publishedVersions.includes(candidate)) {
    throw new Error(`npm already contains version ${candidate}`);
  }
  const currentLatest = distTags?.latest;
  if (currentLatest && semver.valid(currentLatest) && !semver.gt(candidate, currentLatest)) {
    throw new Error(
      `version ${candidate} must be greater than current npm latest ${currentLatest}; automated backport releases are refused`,
    );
  }
  if (distTag !== "latest") {
    const currentChannel = distTags?.[distTag];
    if (currentChannel && semver.valid(currentChannel) && !semver.gt(candidate, currentChannel)) {
      throw new Error(
        `version ${candidate} must be greater than current npm dist-tag ${distTag} version ${currentChannel}`,
      );
    }
  }
  return { version: candidate, distTag };
}

export function interpretCheckRuns(payload, checkName = REQUIRED_CHECK_NAME) {
  const matching = (payload?.check_runs ?? [])
    .filter((run) => run?.name === checkName)
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  const run = matching[0];
  if (!run) return { state: "missing", checkName };
  if (run.status !== "completed") return { state: "pending", checkName, run };
  if (run.conclusion === "success") return { state: "success", checkName, run };
  return { state: "failed", checkName, run };
}

export function compareReleaseVersions(left, right) {
  return semver.compare(parseReleaseVersion(left), parseReleaseVersion(right));
}
