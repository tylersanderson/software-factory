import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  interpretCheckRuns,
  REQUIRED_CHECK_NAME,
  validateRegistryVersionState,
  validateReleaseMetadata,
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

function validateVersionedDocumentation(version) {
  const exampleConfigs = readdirSync(path.join(root, "examples"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `examples/${entry.name}/factory.config.json`)
    .filter((file) => existsSync(path.join(root, file)));
  const versionedFiles = ["README.md", "docs/migration.md", ...exampleConfigs];
  const patterns = [
    /@tylersanderson\/software-factory@([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/g,
    /software-factory\/v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\/assets\/schema/g,
  ];
  const stale = [];
  for (const file of versionedFiles) {
    const content = readFileSync(path.join(root, file), "utf8");
    for (const pattern of patterns) {
      for (const match of content.matchAll(pattern)) {
        if (match[1] !== version) stale.push(`${file}: ${match[1]}`);
      }
    }
  }
  if (stale.length > 0) {
    throw new Error(
      `versioned package/schema documentation must use release version ${version}; stale entries: ${stale.join(", ")}`,
    );
  }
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
  const metadata = validateReleaseMetadata({
    packageJson,
    packageLock,
    changelog,
    tagName: process.env.TAG_NAME,
    releasePrerelease: process.env.RELEASE_PRERELEASE,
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
