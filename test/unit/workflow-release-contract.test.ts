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
});

describe("CI workflow contract", () => {
  test("covers the exact Node floor and uses hardened installs", () => {
    expect(ci).toContain('node: "22.14.0"');
    expect(ci).toContain("npm ci --ignore-scripts --no-audit --no-fund");
  });

  test("splits verification into observable named steps", () => {
    for (const step of [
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
    expect(actionsBlock).not.toContain("semver-major-days");
    expect(dockerBlock).not.toContain("semver-major-days");
  });

  test("tracks actionlint through a pinned Dockerfile", () => {
    expect(read(".github/docker/actionlint/Dockerfile")).toMatch(
      /^FROM rhysd\/actionlint:1\.7\.12@sha256:[0-9a-f]{64}\n$/,
    );
  });

  test("runs scheduled extended compatibility and tooling checks", () => {
    expect(extended).toContain("workflow_dispatch:");
    expect(extended).toContain('node: "26"');
    expect(extended).toContain("node scripts/check-release-tooling.mjs");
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
