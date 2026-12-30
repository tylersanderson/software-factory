import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHANGELOG_FRAGMENT_DIR,
  interpretCheckRuns,
  PACKAGE_NAME,
  parseReleaseVersion,
  readChangelogFragmentDir,
  REQUIRED_CHECK_NAME,
  validateChangelogForPreflight,
  validateChangelogFragmentConsistency,
  validateChangelogFragmentFiles,
  validatePackageLockVersion,
  validateRegistryVersionState,
  validateReleaseMetadata,
  validateVersionedDocumentationContent,
} from "./release-utils.mjs";
import { runNpmProcess } from "./windows-process-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ciPollMs = 30_000;
const ciTimeoutMs = 20 * 60 * 1000;

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8"));
}

function run(command, args, options = {}) {
  if (command === "npm") return runNpmProcess(args, { cwd: root, ...options });
  return execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function gitOutput(args) {
  return run("git", args).trim();
}

function validateMainAncestry() {
  run("git", ["fetch", "--no-tags", "origin", "main"]);
  const result = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error("release commit must be an ancestor of origin/main");
  }
}

async function waitForRequiredCheck(repository, commit) {
  const deadline = Date.now() + ciTimeoutMs;
  for (;;) {
    const payload = JSON.parse(
      run("gh", ["api", `repos/${repository}/commits/${commit}/check-runs?per_page=100`]),
    );
    const interpretation = interpretCheckRuns(payload, REQUIRED_CHECK_NAME);
    if (interpretation.state === "success") return;
    if (interpretation.state === "failed") {
      throw new Error(`required check '${REQUIRED_CHECK_NAME}' failed for ${commit}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for required check '${REQUIRED_CHECK_NAME}' to complete successfully for ${commit}`,
      );
    }
    await sleep(ciPollMs);
  }
}

function npmRegistryMetadata(packageName) {
  try {
    const output = run("npm", ["view", packageName, "versions", "dist-tags", "--json"]);
    const parsed = JSON.parse(output);
    return {
      versions: Array.isArray(parsed.versions)
        ? parsed.versions
        : parsed.versions
          ? [parsed.versions]
          : [],
      distTags: parsed["dist-tags"] ?? {},
    };
  } catch (error) {
    const text = `${error.stdout ?? ""}\n${error.stderr ?? ""}\n${error.message ?? ""}`;
    if (text.includes("E404") || text.includes("404")) {
      return { versions: [], distTags: {} };
    }
    throw error;
  }
}

function versionedDocumentationFiles() {
  const exampleConfigs = readdirSync(path.join(root, "examples"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `examples/${entry.name}/factory.config.json`)
    .filter((file) => existsSync(path.join(root, file)));
  const versionedFiles = ["README.md", "docs/migration.md", ...exampleConfigs];
  return Object.fromEntries(
    versionedFiles.map((file) => [file, readFileSync(path.join(root, file), "utf8")]),
  );
}

function validateVersionedDocumentation(version) {
  validateVersionedDocumentationContent({
    version,
    files: versionedDocumentationFiles(),
  });
}

function readGitHubEventPayload() {
  if (!process.env.GITHUB_EVENT_PATH) return {};
  if (!existsSync(process.env.GITHUB_EVENT_PATH)) return {};
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
}

function writeGitHubOutputs(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}

async function main() {
  const packageJson = readJson("package.json");
  const packageLock = readJson("package-lock.json");
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const fragments = validateChangelogFragmentFiles(
    readChangelogFragmentDir(path.join(root, CHANGELOG_FRAGMENT_DIR)),
  );
  validateChangelogFragmentConsistency(changelog, fragments);

  if (process.argv.includes("--preflight")) {
    if (packageJson.name !== PACKAGE_NAME) {
      throw new Error(`package.json name must be ${PACKAGE_NAME}`);
    }
    const version = parseReleaseVersion(packageJson.version);
    validatePackageLockVersion(packageJson, packageLock);
    validateChangelogForPreflight(changelog, version);
    validateVersionedDocumentation(version);
    console.log(JSON.stringify({ mode: "preflight", version }, null, 2));
    return;
  }

  const eventPayload = readGitHubEventPayload();
  const rehearsal = process.env.GITHUB_EVENT_NAME === "workflow_dispatch";
  const inputs =
    eventPayload.inputs && typeof eventPayload.inputs === "object" ? eventPayload.inputs : {};
  const release =
    eventPayload.release && typeof eventPayload.release === "object" ? eventPayload.release : {};
  const rehearsalNotes =
    typeof inputs.release_notes === "string" && inputs.release_notes.trim()
      ? inputs.release_notes
      : undefined;
  const metadata = validateReleaseMetadata({
    packageJson,
    packageLock,
    changelog,
    tagName: rehearsal ? inputs.tag_name : release.tag_name,
    releasePrerelease: rehearsal ? inputs.prerelease : release.prerelease,
    releaseBody: rehearsal ? rehearsalNotes : typeof release.body === "string" ? release.body : "",
  });

  validateVersionedDocumentation(metadata.version);
  validateMainAncestry();
  const commit = gitOutput(["rev-parse", "HEAD"]);
  if (!process.env.GITHUB_REPOSITORY) {
    throw new Error("GITHUB_REPOSITORY is required");
  }
  await waitForRequiredCheck(process.env.GITHUB_REPOSITORY, commit);

  const registry = npmRegistryMetadata(packageJson.name);
  validateRegistryVersionState({
    version: metadata.version,
    versions: registry.versions,
    distTags: registry.distTags,
  });

  writeGitHubOutputs({ version: metadata.version, distTag: metadata.distTag });
  console.log(JSON.stringify({ ...metadata, commit }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
