import { rmSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHANGELOG_FRAGMENT_DIR,
  composeChangelogFragments,
  insertComposedChangelogEntry,
  parseReleaseVersion,
  readChangelogFragmentDir,
  validateChangelogFragmentConsistency,
  validateChangelogFragmentFiles,
  validateChangelogStructure,
} from "./release-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fragmentDir = path.join(root, CHANGELOG_FRAGMENT_DIR);
const changelogPath = path.join(root, "CHANGELOG.md");

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8"));
}

function parseArgs(argv) {
  const args = { check: false, version: undefined, date: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--check") args.check = true;
    else if (token === "--version") args.version = argv[++index];
    else if (token.startsWith("--version=")) args.version = token.slice("--version=".length);
    else if (token === "--date") args.date = argv[++index];
    else if (token.startsWith("--date=")) args.date = token.slice("--date=".length);
    else throw new Error(`unknown argument '${token}'`);
  }
  return args;
}

function usage() {
  return [
    "Usage:",
    "  node scripts/compose-changelog.mjs --check",
    "  node scripts/compose-changelog.mjs --date YYYY-MM-DD [--version X.Y.Z]",
    "",
    "Validates changelog.d/ fragments and, in compose mode, inserts the dated",
    "release entry into CHANGELOG.md and removes the consumed fragment files.",
  ].join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const fragmentFiles = readChangelogFragmentDir(fragmentDir);
  const fragments = validateChangelogFragmentFiles(fragmentFiles);
  const changelog = readFileSync(changelogPath, "utf8");
  validateChangelogFragmentConsistency(changelog, fragments);

  if (args.check) {
    if (fragments.length === 0) {
      console.log(JSON.stringify({ mode: "check", fragments: [] }, null, 2));
      return;
    }
    console.log(composeChangelogFragments(fragments));
    return;
  }

  if (!args.date) {
    throw new Error(`--date YYYY-MM-DD is required in compose mode\n\n${usage()}`);
  }
  if (fragments.length === 0) {
    throw new Error(`no changelog fragments found in ${CHANGELOG_FRAGMENT_DIR}/`);
  }
  const version = parseReleaseVersion(args.version ?? readJson("package.json").version);
  const entries = validateChangelogStructure(changelog);
  if (entries.some((entry) => entry.version === version)) {
    throw new Error(`CHANGELOG.md already contains an entry for ${version}`);
  }
  const body = composeChangelogFragments(fragments);
  const next = insertComposedChangelogEntry(changelog, version, args.date, body);
  writeFileSync(changelogPath, next);
  for (const name of Object.keys(fragmentFiles)) {
    rmSync(path.join(fragmentDir, name));
  }
  console.log(
    JSON.stringify(
      { mode: "compose", version, date: args.date, consumed: Object.keys(fragmentFiles) },
      null,
      2,
    ),
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
