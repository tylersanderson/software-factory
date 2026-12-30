import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import semver from "semver";

export const PACKAGE_NAME = "sfactory";
export const REQUIRED_CHECK_NAME = "verify-complete";
export const PRERELEASE_CHANNELS = new Set(["alpha", "beta", "rc", "next"]);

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

export const CHANGELOG_SECTIONS = [
  "Breaking",
  "Migration required",
  "Security",
  "Added",
  "Changed",
  "Deprecated",
  "Fixed",
  "Internal",
];

const changelogHeadingPattern = /^## (\S+) — (Unreleased|\d{4}-\d{2}-\d{2})\s*$/;

export function parseChangelogEntries(changelog) {
  const entries = [];
  let entry = null;
  let section = null;
  const lines = String(changelog).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("## ")) {
      const match = line.match(changelogHeadingPattern);
      const status = match?.[2] ?? "";
      entry = {
        version: match?.[1] ?? "",
        date: status === "Unreleased" ? null : status,
        unreleased: status === "Unreleased",
        rawHeading: line,
        line: index + 1,
        body: "",
        sections: [],
        malformedHeading: !match,
      };
      entries.push(entry);
      section = null;
      continue;
    }
    if (!entry) continue;
    if (line.startsWith("### ")) {
      section = { name: line.slice(4).trim(), line: index + 1, body: "" };
      entry.sections.push(section);
      continue;
    }
    if (section) section.body += `${line}\n`;
    else entry.body += `${line}\n`;
  }
  return entries;
}

export function isRealCalendarDate(value) {
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function validateChangelogStructure(changelog) {
  const entries = parseChangelogEntries(changelog);
  const errors = [];
  if (entries.length === 0) errors.push("CHANGELOG.md must contain at least one version entry");
  const seen = new Set();
  let previousDatedVersion = null;
  const recognized = new Set(CHANGELOG_SECTIONS);
  for (const [index, entry] of entries.entries()) {
    const label = entry.rawHeading || `line ${entry.line}`;
    if (entry.malformedHeading) {
      errors.push(
        `${label}: version headings must use exactly '## X.Y.Z — YYYY-MM-DD' or '## X.Y.Z — Unreleased'`,
      );
    }
    let entryVersionIsCanonical = false;
    if (!entry.malformedHeading) {
      try {
        parseReleaseVersion(entry.version);
        entryVersionIsCanonical = true;
      } catch (error) {
        errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (seen.has(entry.version)) {
      errors.push(`${label}: duplicate changelog version ${entry.version}`);
    }
    seen.add(entry.version);
    if (entry.unreleased && index !== 0) {
      errors.push(`${label}: an Unreleased entry may appear only as the first changelog entry`);
    }
    if (!entry.unreleased) {
      if (!isRealCalendarDate(entry.date)) {
        errors.push(`${label}: '${entry.date}' is not a real calendar date`);
      }
      if (
        entryVersionIsCanonical &&
        previousDatedVersion &&
        semver.gte(entry.version, previousDatedVersion)
      ) {
        errors.push(`${label}: dated entries must be in strictly descending semver order`);
      }
      if (entryVersionIsCanonical) previousDatedVersion = entry.version;
    }
    const entryContent =
      `${entry.body}\n${entry.sections.map((item) => item.body).join("\n")}`.trim();
    if (!entryContent) errors.push(`${label}: changelog entry is empty`);
    const recognizedSections = entry.sections.filter((item) => recognized.has(item.name));
    if (recognizedSections.length === 0) {
      errors.push(
        `${label}: entry must contain at least one recognized ### section (${CHANGELOG_SECTIONS.join(", ")})`,
      );
    }
    let previousSectionOrder = -1;
    const seenSections = new Set();
    for (const section of entry.sections) {
      if (!recognized.has(section.name)) {
        errors.push(`${label}: unrecognized changelog section '${section.name}'`);
        continue;
      }
      const order = CHANGELOG_SECTIONS.indexOf(section.name);
      if (seenSections.has(section.name)) {
        errors.push(`${label}: duplicate changelog section '${section.name}'`);
      }
      if (order < previousSectionOrder) {
        errors.push(
          `${label}: sections must use the canonical order ${CHANGELOG_SECTIONS.join(", ")}`,
        );
      }
      previousSectionOrder = Math.max(previousSectionOrder, order);
      seenSections.add(section.name);
      if (!section.body.trim()) {
        errors.push(`${label}: section '${section.name}' is empty`);
      }
    }
    if (
      entry.sections.some((section) => section.name === "Breaking") &&
      !entry.sections.some((section) => section.name === "Migration required")
    ) {
      errors.push(`${label}: a Breaking section requires a Migration required section`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`changelog structure is invalid:\n- ${errors.join("\n- ")}`);
  }
  return entries;
}

function findChangelogEntry(changelog, version) {
  const entries = validateChangelogStructure(changelog);
  const canonical = parseReleaseVersion(version);
  return entries.find((entry) => entry.version === canonical);
}

export function validateChangelogForRelease(changelog, version) {
  const canonical = parseReleaseVersion(version);
  const entries = validateChangelogStructure(changelog);
  const entry = entries.find((item) => item.version === canonical);
  if (!entry) throw new Error(`CHANGELOG.md must contain an entry for ${canonical}`);
  if (entry.unreleased) {
    throw new Error(`CHANGELOG.md entry for ${canonical} must be dated before release`);
  }
  if (entries.some((item) => item.unreleased)) {
    throw new Error("CHANGELOG.md must not contain an Unreleased entry during release validation");
  }
  return entry;
}

export function validateChangelogForPreflight(changelog, version) {
  const canonical = parseReleaseVersion(version);
  const entry = findChangelogEntry(changelog, canonical);
  if (!entry) {
    throw new Error(`CHANGELOG.md must contain an entry for package version ${canonical}`);
  }
  return entry;
}

export const CHANGELOG_FRAGMENT_DIR = "changelog.d";
export const CHANGELOG_FRAGMENT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}\.md$/;
export const CHANGELOG_FRAGMENT_MAX_BODY_LENGTH = 4000;

export function readChangelogFragmentDir(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw error;
  }
  const files = {};
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    files[entry.name] = readFileSync(path.join(directory, entry.name), "utf8");
  }
  return files;
}

function parseFragmentContent(fileName, content) {
  const errors = [];
  const text = String(content).replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    errors.push("must start with a '---' front-matter delimiter");
    return { errors };
  }
  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === "---") {
      closing = index;
      break;
    }
  }
  if (closing === -1) {
    errors.push("front matter is missing its closing '---' delimiter");
    return { errors };
  }
  let section;
  for (const line of lines.slice(1, closing)) {
    if (!line.trim()) continue;
    const match = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (!match) {
      errors.push(`malformed front-matter line '${line}'`);
      continue;
    }
    if (match[1] !== "section") {
      errors.push(`unsupported front-matter key '${match[1]}' (only 'section' is allowed)`);
      continue;
    }
    if (section !== undefined) {
      errors.push("duplicate 'section' front-matter key");
      continue;
    }
    section = match[2].trim();
  }
  if (section === undefined) {
    errors.push("front matter must declare a 'section' key");
  } else if (!CHANGELOG_SECTIONS.includes(section)) {
    errors.push(
      `section '${section}' is not a recognized changelog section (${CHANGELOG_SECTIONS.join(", ")})`,
    );
  }
  const body = lines
    .slice(closing + 1)
    .join("\n")
    .trim();
  if (!body) {
    errors.push("fragment body is empty; write consumer-oriented entry text");
  } else {
    if (body.length > CHANGELOG_FRAGMENT_MAX_BODY_LENGTH) {
      errors.push(`fragment body exceeds ${CHANGELOG_FRAGMENT_MAX_BODY_LENGTH} characters`);
    }
    const bodyLines = body.split("\n");
    for (const line of bodyLines) {
      if (/^#{1,6}\s/.test(line)) {
        errors.push("fragment body must not contain markdown headings");
        break;
      }
    }
    if (/^[*+]\s/.test(bodyLines[0])) {
      errors.push("fragment body must not start with a '*' or '+' bullet marker");
    }
    if (bodyLines.slice(1).some((line) => /^\s*-\s/.test(line))) {
      errors.push(
        "one fragment records exactly one changelog entry; split additional bullets into their own fragment files",
      );
    }
  }
  return { errors, section, body };
}

export function validateChangelogFragmentFiles(files) {
  const fragments = [];
  const errors = [];
  const seenIds = new Map();
  for (const name of Object.keys(files).sort()) {
    const validName = CHANGELOG_FRAGMENT_NAME_PATTERN.test(name);
    if (!validName) {
      errors.push(
        `${name}: fragment filenames must match '<change-id>.md' with a lowercase change id of letters, digits, and hyphens`,
      );
    }
    const stem = /\.md$/i.test(name) ? name.slice(0, -".md".length).toLowerCase() : name;
    if (seenIds.has(stem)) {
      errors.push(`${name}: duplicate fragment id '${stem}' also used by ${seenIds.get(stem)}`);
      continue;
    }
    seenIds.set(stem, name);
    if (!validName) continue;
    const id = stem;
    const parsed = parseFragmentContent(name, files[name]);
    for (const error of parsed.errors) errors.push(`${name}: ${error}`);
    if (parsed.errors.length === 0) {
      fragments.push({ id, section: parsed.section, body: parsed.body.replace(/^-\s+/, "") });
    }
  }
  if (errors.length > 0) {
    throw new Error(`changelog fragments are invalid:\n- ${errors.join("\n- ")}`);
  }
  return fragments;
}

export function composeChangelogFragments(fragments) {
  const bySection = new Map();
  for (const fragment of [...fragments].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const list = bySection.get(fragment.section) ?? [];
    list.push(fragment);
    bySection.set(fragment.section, list);
  }
  return CHANGELOG_SECTIONS.filter((name) => bySection.has(name))
    .map(
      (name) =>
        `### ${name}\n\n${bySection
          .get(name)
          .map((fragment) => `- ${fragment.body.split("\n").join("\n  ")}`)
          .join("\n")}`,
    )
    .join("\n\n");
}

export function validateChangelogFragmentConsistency(changelog, fragments) {
  if (fragments.length === 0) return;
  const unreleased = parseChangelogEntries(changelog).find((entry) => entry.unreleased);
  if (unreleased) {
    throw new Error(
      `CHANGELOG.md contains an Unreleased entry (${unreleased.rawHeading}) while changelog fragments are pending in ${CHANGELOG_FRAGMENT_DIR}/; compose the fragments with 'node scripts/compose-changelog.mjs' or remove them`,
    );
  }
}

export function insertComposedChangelogEntry(changelog, version, date, body) {
  const canonical = parseReleaseVersion(version);
  if (!isRealCalendarDate(date)) {
    throw new Error(
      `release date '${String(date)}' is not a real calendar date in YYYY-MM-DD form`,
    );
  }
  if (!String(body ?? "").trim()) {
    throw new Error("composed changelog entry body must be non-empty");
  }
  const lines = String(changelog).replace(/\r\n/g, "\n").split("\n");
  const firstHeading = lines.findIndex((line) => line.startsWith("## "));
  const entry = `## ${canonical} — ${date}\n\n${body.trim()}\n`;
  const next =
    firstHeading === -1
      ? `${lines.join("\n").replace(/\s*$/, "")}\n\n${entry}`
      : `${lines.slice(0, firstHeading).join("\n").replace(/\s*$/, "")}\n\n${entry}\n${lines.slice(firstHeading).join("\n")}`;
  validateChangelogStructure(next);
  return next.endsWith("\n") ? next : `${next}\n`;
}

function markdownHeadings(markdown) {
  const headings = new Set();
  for (const line of String(markdown).split(/\r?\n/)) {
    const match = line.match(/^#{2,3}\s+(.+?)\s*#*\s*$/);
    if (match) headings.add(match[1].trim().toLowerCase());
  }
  return headings;
}

export function validateReleaseNotesConsistency({ version, changelog, releaseBody }) {
  const canonical = parseReleaseVersion(version);
  if (!String(releaseBody ?? "").trim()) {
    throw new Error(`GitHub release notes for ${canonical} must be non-empty`);
  }
  const escapedVersion = canonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const versionMention = new RegExp(
    `(^|[^0-9A-Za-z.+-])v?${escapedVersion}(?=$|[^0-9A-Za-z.+-]|\\.(?![0-9A-Za-z+-]))`,
  );
  if (!versionMention.test(releaseBody)) {
    throw new Error(`GitHub release notes must mention ${canonical} or v${canonical}`);
  }
  const entry = validateChangelogForRelease(changelog, canonical);
  const headings = markdownHeadings(releaseBody);
  const missing = entry.sections
    .map((section) => section.name)
    .filter((name) => !headings.has(name.toLowerCase()));
  if (missing.length > 0) {
    throw new Error(
      `GitHub release notes must contain headings matching the changelog sections: ${missing.join(", ")}`,
    );
  }
  return true;
}

export function validateVersionedDocumentationContent({ version, files }) {
  const canonical = parseReleaseVersion(version);
  const packageReference = `${PACKAGE_NAME}@${canonical}`;
  const missing = [];
  const readme = files?.["README.md"] ?? "";
  if (!readme.includes(packageReference)) {
    missing.push(`README.md must contain exact package reference ${packageReference}`);
  }
  const migration = files?.["docs/migration.md"] ?? "";
  if (!migration.includes(packageReference)) {
    missing.push(`docs/migration.md must contain exact package reference ${packageReference}`);
  }
  const versionReferencePattern =
    "[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?";
  const patterns = [
    new RegExp(`(?<![A-Za-z0-9_@/.-])sfactory@(${versionReferencePattern})`, "g"),
    new RegExp(`software-factory/v(${versionReferencePattern})/assets/schema`, "g"),
  ];
  const stale = [];
  for (const [file, content] of Object.entries(files ?? {})) {
    for (const pattern of patterns) {
      for (const match of content.matchAll(pattern)) {
        if (match[1] !== canonical) stale.push(`${file}: ${match[1]}`);
      }
    }
  }
  const problems = [...missing, ...stale.map((item) => `stale version reference ${item}`)];
  if (problems.length > 0) {
    throw new Error(`versioned documentation is inconsistent:\n- ${problems.join("\n- ")}`);
  }
  return true;
}

export function hasDatedChangelogEntry(changelog, version) {
  try {
    validateChangelogForRelease(changelog, version);
    return true;
  } catch {
    return false;
  }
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
  releaseBody,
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
  validateChangelogForRelease(changelog, version);
  if (releaseBody !== undefined) {
    validateReleaseNotesConsistency({ version, changelog, releaseBody });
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
