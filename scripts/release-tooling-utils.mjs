import semver from "semver";

export const SUPPORTED_NPM_MAJOR = 12;

export function parsePinnedNpm(workflowText) {
  const versionMatch = workflowText.match(/NPM_RELEASE_VERSION:\s*"?([0-9]+\.[0-9]+\.[0-9]+)"?/);
  const digestMatch = workflowText.match(/NPM_RELEASE_SHA512:\s*"?([0-9a-f]{128})"?/);
  if (!versionMatch || !digestMatch) {
    throw new Error("publish.yml is missing pinned NPM_RELEASE_VERSION or NPM_RELEASE_SHA512");
  }
  return { version: versionMatch[1], sha512: digestMatch[1] };
}

export function integrityToHex(integrity) {
  const [algorithm, encoded] = integrity.split("-", 2);
  if (algorithm !== "sha512" || !encoded)
    throw new Error(`unsupported npm integrity '${integrity}'`);
  return Buffer.from(encoded, "base64").toString("hex");
}

export async function fetchNpmPackument(fetchImplementation = fetch) {
  const response = await fetchImplementation("https://registry.npmjs.org/npm");
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);
  return response.json();
}

export function latestStableMajorVersion(packument, major = SUPPORTED_NPM_MAJOR) {
  const versions = Object.keys(packument.versions ?? {}).filter((version) => {
    const parsed = semver.parse(version);
    return (
      parsed &&
      parsed.major === major &&
      parsed.prerelease.length === 0 &&
      parsed.build.length === 0
    );
  });
  if (versions.length === 0) throw new Error(`no stable npm ${major}.x versions found`);
  return versions.sort(semver.rcompare)[0];
}

export function evaluatePinnedNpm(packument, pinned, major = SUPPORTED_NPM_MAJOR) {
  if (!semver.valid(pinned.version) || semver.major(pinned.version) !== major) {
    return {
      state: "unsupported-major",
      message: `pinned npm ${pinned.version} is outside the supported npm ${major}.x release line`,
    };
  }
  const metadata = packument.versions?.[pinned.version];
  if (!metadata) {
    return {
      state: "missing",
      message: `npm ${pinned.version} is not present in registry metadata`,
    };
  }
  const expectedHex = integrityToHex(metadata.dist.integrity);
  if (expectedHex !== pinned.sha512) {
    return {
      state: "digest-mismatch",
      message: `pinned npm ${pinned.version} digest does not match registry integrity`,
    };
  }
  const latestSupported = latestStableMajorVersion(packument, major);
  if (semver.gt(latestSupported, pinned.version)) {
    return {
      state: "outdated",
      latestSupported,
      message: `pinned npm ${pinned.version} is behind latest supported npm ${latestSupported}`,
    };
  }
  const latestOverall = packument["dist-tags"]?.latest;
  const majorNotice =
    !semver.valid(latestOverall) || semver.major(latestOverall) === major
      ? undefined
      : `npm latest is ${latestOverall}; major upgrades require deliberate compatibility review`;
  return { state: "current", latestSupported, latestOverall, majorNotice };
}
