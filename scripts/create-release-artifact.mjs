import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectReleaseArtifactFile, sha256Hex } from "./release-artifact-utils.mjs";
import { runNpmProcess } from "./windows-process-utils.mjs";
import { PACKAGE_NAME } from "./release-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(root, "release-artifact-output");

function run(command, args) {
  if (command === "npm") return runNpmProcess(args, { cwd: root });
  return execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function writeGitHubOutput(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
}

function writeSummary(lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

function packOnce(destination) {
  mkdirSync(destination, { recursive: true });
  run("npm", ["pack", "--ignore-scripts", "--pack-destination", destination]);
  const tarballs = readdirSync(destination).filter((entry) => entry.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error(`expected exactly one release tarball, found ${tarballs.length}`);
  }
  return path.join(destination, tarballs[0]);
}

function writeSbom(fileName, args) {
  const output = run("npm", ["sbom", ...args]);
  const parsed = JSON.parse(output);
  writeFileSync(path.join(outputDir, fileName), `${JSON.stringify(parsed, null, 2)}\n`);
  return readFileSync(path.join(outputDir, fileName));
}

function main() {
  const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  if (packageJson.name !== PACKAGE_NAME) {
    throw new Error(`package.json name must be ${PACKAGE_NAME}`);
  }
  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });

  const reproductionDir = mkdtempSync(path.join(tmpdir(), "software-factory-release-repro-"));
  let firstSha256;
  try {
    run("npm", ["run", "build"]);
    firstSha256 = sha256Hex(readFileSync(packOnce(reproductionDir)));
    run("npm", ["run", "build"]);
  } finally {
    rmSync(reproductionDir, { recursive: true, force: true });
  }

  const artifactPath = packOnce(outputDir);
  const artifactFile = path.basename(artifactPath);
  if (sha256Hex(readFileSync(artifactPath)) !== firstSha256) {
    throw new Error("two clean release builds did not produce identical tarball SHA-256 digests");
  }
  const artifact = inspectReleaseArtifactFile(artifactPath, {
    expectedName: packageJson.name,
    expectedVersion: packageJson.version,
  });

  const runtimeSbom = writeSbom("sbom-runtime.spdx.json", [
    "--sbom-format",
    "spdx",
    "--sbom-type",
    "library",
    "--package-lock-only",
    "--omit=dev",
  ]);
  const buildSbom = writeSbom("sbom-build.cyclonedx.json", [
    "--sbom-format",
    "cyclonedx",
    "--sbom-type",
    "library",
    "--package-lock-only",
  ]);

  const checksumEntries = [
    [artifactFile, artifact.sha256],
    ["sbom-runtime.spdx.json", sha256Hex(runtimeSbom)],
    ["sbom-build.cyclonedx.json", sha256Hex(buildSbom)],
  ];
  writeFileSync(
    path.join(outputDir, "checksums.txt"),
    checksumEntries.map(([file, digest]) => `${digest}  ${file}`).join("\n") + "\n",
  );
  const metadata = {
    packageName: packageJson.name,
    version: packageJson.version,
    artifactFile,
    artifactSha256: artifact.sha256,
    artifactBytes: artifact.size,
    fileCount: artifact.inspection.fileCount,
    reproducibility: "two-clean-builds-identical-sha256",
  };
  writeFileSync(path.join(outputDir, "artifact.json"), `${JSON.stringify(metadata, null, 2)}\n`);

  const artifactName = `npm-release-${packageJson.version}${process.env.RELEASE_ARTIFACT_NAME_SUFFIX ?? ""}`;
  writeGitHubOutput({
    artifactName: artifactName,
    artifactFile: artifactFile,
    artifactSha256: artifact.sha256,
    artifactBytes: artifact.size,
  });
  writeSummary([
    "## Release artifact ready for approval",
    "",
    `- Package: \`${packageJson.name}\``,
    `- Version: \`${packageJson.version}\``,
    `- Tarball: \`${artifactFile}\``,
    `- SHA-256: \`${artifact.sha256}\``,
    `- Size: ${artifact.size} bytes`,
    `- Packed files inspected: ${artifact.inspection.fileCount}`,
    "- Reproducibility check: two independent clean builds produced the same tarball SHA-256",
    "",
    "The artifact directory also contains runtime SPDX and build CycloneDX SBOMs plus checksums.",
  ]);
  console.log(JSON.stringify({ ...metadata, artifactName }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
