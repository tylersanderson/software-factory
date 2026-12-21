import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { EXPECTED_ASSET_FILES } from "../../scripts/release-artifact-utils.mjs";

function read(file: string): string {
  return readFileSync(file, "utf8");
}

const ci = read(".github/workflows/ci.yml");
const publish = read(".github/workflows/publish.yml");
const extended = read(".github/workflows/extended-compatibility.yml");
const dependabot = read(".github/dependabot.yml");
const publishingDocs = read("docs/publishing.md");
const securityDocs = read("docs/security.md");
const codeowners = read(".github/CODEOWNERS");
const releaseArtifactScript = read("scripts/create-release-artifact.mjs");
const buildTsconfig = read("tsconfig.build.json");

function stageJob(): string {
  return publish.slice(publish.indexOf("  stage-release:"));
}

function buildJob(): string {
  return publish.slice(publish.indexOf("  build-release:"), publish.indexOf("  stage-release:"));
}

describe("publish workflow security contract", () => {
  test("splits unprivileged build from minimal OIDC staging", () => {
    expect(publish.slice(0, publish.indexOf("jobs:"))).not.toContain("id-token: write");
    expect(publish).toContain("build-release:");
    expect(publish).toContain("stage-release:");
    expect(buildJob()).not.toContain("id-token: write");
    expect(buildJob()).not.toContain("environment: npm-release");
    expect(stageJob()).toContain("environment: npm-release");
    expect(stageJob()).toContain("id-token: write");
    expect(stageJob()).toContain("attestations: write");
  });

  test("privileged staging does not check out, install, build, or test project code", () => {
    expect(stageJob()).not.toContain("actions/checkout@");
    expect(stageJob()).not.toContain("npm ci");
    expect(stageJob()).not.toContain("npm run build");
    expect(stageJob()).not.toContain("npm run test");
  });

  test("stages the exact digest-verified artifact and never directly publishes", () => {
    expect(publish).toContain("npm stage publish");
    expect(publish).not.toMatch(/\bnpm publish\b/);
    expect(publish).toContain("sha256sum -c -");
    expect(publish.indexOf("Verify exact artifact digest")).toBeLessThan(
      publish.indexOf("Stage exact artifact with npm trusted publishing"),
    );
    expect(publish.indexOf("Tests")).toBeLessThan(publish.indexOf("Rebuild clean release runtime"));
    expect(publish.indexOf("Rebuild clean release runtime")).toBeLessThan(
      publish.indexOf("Verify release inputs remain unmodified"),
    );
    expect(publish.indexOf("Verify release inputs remain unmodified")).toBeLessThan(
      publish.indexOf("Create inspected release artifact"),
    );
  });

  test("revalidates live registry ordering in the isolated staging job", () => {
    expect(stageJob()).toContain("Revalidate npm registry ordering");
    expect(stageJob()).toContain("npm/node_modules/semver");
    expect(stageJob()).toContain('text.includes("E404")');
    expect(stageJob().indexOf("Revalidate npm registry ordering")).toBeLessThan(
      stageJob().indexOf("Attest release artifact"),
    );
    expect(stageJob().indexOf("Revalidate npm registry ordering")).toBeLessThan(
      stageJob().indexOf("Stage exact artifact with npm trusted publishing"),
    );
    expect(publish).toContain("npm view ${staged.name");
    expect(stageJob().match(/const distTags = /g)).toHaveLength(1);
  });

  test("uses canonical validation, non-cancelling concurrency, and no npm cache", () => {
    expect(publish).toContain("node scripts/validate-release.mjs");
    expect(read("scripts/validate-release.mjs")).toContain("validateVersionedDocumentation");
    expect(publish).toContain("cancel-in-progress: false");
    expect(publish).toContain("package-manager-cache: false");
    expect(publish).toContain("path: release-artifact-output/");
    expect(publish).not.toContain("cache: npm");
  });

  test("keeps the npm CLI integrity-pinned and version-asserted", () => {
    expect(publish).toContain('NPM_RELEASE_VERSION: "12.2.3"');
    expect(publish).toContain("NPM_RELEASE_SHA512:");
    expect(publish).toContain('test "$(npm --version)" = "$NPM_RELEASE_VERSION"');
  });

  test("requires reproducible clean builds and minimal published output", () => {
    expect(releaseArtifactScript.match(/run\("npm", \["run", "build"\]\)/g)).toHaveLength(2);
    expect(releaseArtifactScript).toContain("two clean release builds did not produce identical");
    expect(buildTsconfig).toContain('"sourceMap": false');
    expect(buildTsconfig).toContain('"declarationMap": false');
  });

  test("release and pack scripts centralize Windows-aware npm execution", () => {
    for (const file of [
      "scripts/create-release-artifact.mjs",
      "scripts/validate-release.mjs",
      "scripts/pack-smoke.mjs",
    ]) {
      expect(read(file)).toContain("windows-process-utils.mjs");
    }
    expect(read("scripts/create-release-artifact.mjs")).toContain("runNpmProcess");
    expect(read("scripts/validate-release.mjs")).toContain("runNpmProcess");
    const packSmoke = read("scripts/pack-smoke.mjs");
    expect(packSmoke).toContain("runCrossPlatformProcess");
    expect(packSmoke).not.toContain("quoteShell");
    expect(packSmoke).not.toContain("shell: true");
  });

  test("npm files metadata and release validation use the same explicit asset policy", () => {
    const packageJson = JSON.parse(read("package.json")) as { files: string[] };
    expect(packageJson.files.filter((file) => file.startsWith("assets/")).sort()).toEqual(
      [...EXPECTED_ASSET_FILES].sort(),
    );
    expect(packageJson.files).not.toContain("assets");
  });

  test("npm files metadata includes CHANGELOG as explicit root transparency metadata", () => {
    const packageJson = JSON.parse(read("package.json")) as { files: string[] };
    for (const file of ["README.md", "LICENSE", "SECURITY.md", "CHANGELOG.md"]) {
      expect(packageJson.files).toContain(file);
    }
    expect(packageJson.files).not.toContain("SUPPORT.md");
    expect(packageJson.files).not.toContain("MAINTAINERS.md");
  });

  test("supports manual validation rehearsal without any staging authority", () => {
    expect(publish).toContain("workflow_dispatch:");
    expect(publish).toContain("tag_name:");
    expect(publish).toContain("prerelease:");
    expect(publish).toContain("release_notes:");
    expect(publish).toContain("Mark manual validation rehearsal");
    expect(stageJob()).toContain("if: ${{ github.event_name == 'release' }}");
    expect(stageJob()).toContain("environment: npm-release");
    expect(stageJob()).toContain("id-token: write");
    expect(buildJob()).not.toContain("id-token: write");
  });

  test("release validation reads event payloads and never interpolates notes into shell", () => {
    const script = read("scripts/validate-release.mjs");
    expect(script).toContain("eventPayload.release");
    expect(script).toContain("release.body");
    expect(script).toContain("inputs.release_notes");
    expect(script).toContain("inputs.tag_name");
    expect(script).toContain("inputs.prerelease");
    expect(publish).not.toContain("github.event.release.body");
    expect(publish).not.toContain("github.event.release.tag_name");
    expect(publish).not.toContain("github.event.release.prerelease");
    expect(publish).not.toContain("RELEASE_NOTES:");
    expect(publish).not.toContain("TAG_NAME:");
    expect(publish).not.toContain("RELEASE_PRERELEASE:");
  });

  test("manual rehearsal cannot reach download, attestation, OIDC, or npm staging", () => {
    const dispatchOnlyStage = stageJob();
    expect(dispatchOnlyStage).toContain("if: ${{ github.event_name == 'release' }}");
    expect(dispatchOnlyStage).not.toContain("actions/checkout@");
    expect(dispatchOnlyStage).not.toContain("npm ci");
    expect(dispatchOnlyStage).not.toContain("npm run build");
    expect(dispatchOnlyStage).not.toContain("npm run test");
    expect(dispatchOnlyStage.indexOf("Verify exact artifact digest")).toBeLessThan(
      dispatchOnlyStage.indexOf("Revalidate npm registry ordering"),
    );
    expect(dispatchOnlyStage.indexOf("Revalidate npm registry ordering")).toBeLessThan(
      dispatchOnlyStage.indexOf("Stage exact artifact with npm trusted publishing"),
    );
  });
});

describe("CI workflow contract", () => {
  test("covers the exact Node floor, Node 24 platforms, and hardened installs", () => {
    expect(ci).toContain('node: "22.14.0"');
    expect(ci).toContain('os: macos-latest\n            node: "24"');
    expect(ci).toContain('os: windows-latest\n            node: "24"');
    expect(ci).toContain("npm ci --ignore-scripts --no-audit --no-fund");
  });

  test("emits compatibility version evidence in primary and extended CI", () => {
    for (const workflow of [ci, extended]) {
      expect(workflow).toContain("Record compatibility versions");
      expect(workflow).toContain("node scripts/print-compat-versions.mjs");
    }
    const script = read("scripts/print-compat-versions.mjs");
    expect(script).toContain("GITHUB_STEP_SUMMARY");
    expect(script).toContain("process.arch");
    expect(script).toContain("process.platform");
    expect(script).toContain('firstLine("npm", ["--version"])');
    expect(script).toContain('firstLine("git", ["--version"])');
    expect(script).toContain('firstLine(shellExecutable, ["--version"])');
  });

  test("splits verification into observable named steps", () => {
    for (const step of [
      "Release preflight",
      "Check formatting",
      "Lint source",
      "Typecheck",
      "Build",
      "Tests",
      "Package smoke",
    ]) {
      expect(ci).toContain(`name: ${step}`);
    }
  });

  test("publishes report-only coverage and rerun-safe test artifacts", () => {
    expect(ci).toContain("npm run test:coverage");
    expect(ci).toContain("coverage-summary.json");
    expect(ci).toContain("Upload test results");
    expect(ci).toContain("-attempt-${{ github.run_attempt }}");
    expect(ci).not.toMatch(/coverage.*threshold|lines:\s*\d+/i);
  });

  test("provides a stable aggregator check and job timeouts", () => {
    expect(ci).toContain("verify-complete:");
    expect(ci).toContain("timeout-minutes:");
    expect(ci).toContain("workflow_lint:");
  });
});

describe("dependency and compatibility automation contract", () => {
  test("hardens Dependabot updates with ecosystem-valid cooldown keys", () => {
    expect(dependabot).toContain("versioning-strategy: increase");
    expect(dependabot).toContain("cooldown:");
    expect(dependabot).toContain("groups:");
    expect(dependabot).toContain("package-ecosystem: docker");
    const npmBlock = dependabot.slice(
      dependabot.indexOf("package-ecosystem: npm"),
      dependabot.indexOf("package-ecosystem: github-actions"),
    );
    const actionsBlock = dependabot.slice(
      dependabot.indexOf("package-ecosystem: github-actions"),
      dependabot.indexOf("package-ecosystem: docker"),
    );
    const dockerBlock = dependabot.slice(dependabot.indexOf("package-ecosystem: docker"));
    expect(npmBlock).toContain("semver-major-days: 14");
    expect(npmBlock).toMatch(/ignore:\s+- dependency-name: typescript\s+versions:\s+- 7\.x/);
    expect(actionsBlock).not.toContain("semver-major-days");
    expect(dockerBlock).not.toContain("semver-major-days");
  });

  test("tracks actionlint through a pinned Dockerfile", () => {
    expect(read(".github/docker/actionlint/Dockerfile")).toMatch(
      /^FROM rhysd\/actionlint:1\.7\.12@sha256:[0-9a-f]{64}\n$/,
    );
  });

  test("pins the minimum-git image, musl Node runtime, and checksum", () => {
    const dockerfile = read(".github/docker/git-minimum/Dockerfile");
    expect(dockerfile).toContain(
      "FROM alpine:3.16@sha256:452e7292acee0ee16c332324d7de05fa2c99f9994ecc9f0779c602916a672ae4",
    );
    expect(dockerfile).toContain("git=2.36.6-r0");
    expect(dockerfile).toContain("ARG NODE_VERSION=22.23.3");
    expect(dockerfile).toContain(
      "ARG NODE_SHA256=0564c678817e6b6fd7860689283185cecdf42e644135b45636094757b9a7922b",
    );
    expect(dockerfile).toContain("node-v${NODE_VERSION}-linux-x64-musl.tar.xz");
    expect(dockerfile).toContain("sha256sum -c -");
    expect(dockerfile).toContain("ARG LIBGCC_VERSION=13.2.1_git20231014-r0");
    expect(dockerfile).toContain("ARG LIBSTDCXX_VERSION=13.2.1_git20231014-r0");
    expect(dockerfile).toContain("libgcc=${LIBGCC_VERSION}");
    expect(dockerfile).toContain("libstdc++=${LIBSTDCXX_VERSION}");
    expect(read("scripts/minimum-git-smoke.mjs")).toContain("expected git 2.36.6");
  });

  test("runs scheduled extended compatibility, npm-version, minimum-git, and tooling checks", () => {
    expect(extended).toContain("workflow_dispatch:");
    expect(extended).toContain('node: "26"');
    expect(extended).toContain("node scripts/check-release-tooling.mjs");
    expect(extended).toContain("npm_compatibility:");
    expect(extended).toContain('npm: ["10.9.11", "11.21.3", "12.2.3"]');
    expect(extended).toContain("os: [ubuntu-latest, macos-latest, windows-latest]");
    expect(extended).toContain(
      "npm install --global npm@${{ matrix.npm }} --ignore-scripts --no-audit --no-fund",
    );
    expect(extended).toContain("npm run test:pack");
    expect(extended).toContain("minimum_git:");
    expect(extended).toContain("docker build --platform linux/amd64 --tag sfactory-git-minimum");
    expect(extended).toContain("--platform linux/amd64 --network none");
    expect(extended).toContain('"$WORKSPACE:/repo:ro"');
  });
});

describe("documentation and ownership contract", () => {
  test("documents stage-only trusted publishing and human npm approval", () => {
    expect(publishingDocs).toContain("--allow-stage-publish");
    expect(publishingDocs).toContain("npm stage approve");
    expect(publishingDocs).toContain("npm access set mfa=publish");
    expect(publishingDocs).toContain("verify-complete");
    expect(publishingDocs).toContain("re-check live registry state");
    expect(publishingDocs).toContain("--source-ref refs/tags/vX.Y.Z");
    expect(securityDocs).toContain("refs/tags/v*");
    expect(securityDocs).toContain("npm stage publish");
    expect(securityDocs).toContain("revalidates live npm registry ordering");
  });

  test("covers release control-plane files in CODEOWNERS", () => {
    for (const pattern of [
      "/.github/workflows/",
      "/package.json",
      "/package-lock.json",
      "/scripts/pack-smoke.mjs",
      "/scripts/validate-release.mjs",
      "/docs/publishing.md",
      "/docs/security.md",
      "/AGENTS.md",
      "/CONTRIBUTING.md",
      "/CODE_OF_CONDUCT.md",
      "/SUPPORT.md",
      "/MAINTAINERS.md",
      "/CHANGELOG.md",
      "/.github/ISSUE_TEMPLATE/",
      "/assets/skills/",
      "/assets/templates/",
      "/assets/schema/",
      "/src/hooks/",
      "/src/sync/",
      "/src/core/guard.ts",
      "/src/core/worktree.ts",
      "/src/core/trust.ts",
    ]) {
      expect(codeowners).toContain(pattern);
    }
    expect(codeowners).toContain("* @tylersanderson");
  });
});
