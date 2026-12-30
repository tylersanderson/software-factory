import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { readme } from "../helpers/docs-contract.js";

describe("README documentation contracts", () => {
  test("quick start teaches specification before implementation", () => {
    const docs = readme();
    const draft = docs.indexOf("--label factory:draft");
    const spec = docs.indexOf("/factory-spec");
    const run = docs.indexOf("/factory-run <issue>");
    expect(draft).toBeGreaterThanOrEqual(0);
    expect(spec).toBeGreaterThan(draft);
    expect(run).toBeGreaterThan(spec);
  });

  test("onboarding remediation avoids non-force init reruns and documents portable tarballs", () => {
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(troubleshooting).not.toContain("rerun init with `--verify-command`");
    expect(troubleshooting).toContain("init refuses to overwrite an existing config");
    expect(readme()).toContain("vendor/sfactory");
    expect(readme()).toContain("machine-specific absolute or temporary tarball path");
  });

  test("README links contributor, support, maintainer, conduct, security, and API documentation", () => {
    const docs = readme();
    for (const link of [
      "CONTRIBUTING.md",
      "SUPPORT.md",
      "MAINTAINERS.md",
      "CODE_OF_CONDUCT.md",
      "SECURITY.md",
      "docs/api.md",
    ]) {
      expect(docs, `README missing link to ${link}`).toContain(link);
    }
  });

  test("dedicated CLI and operational references exist", () => {
    for (const file of [
      "docs/cli.md",
      "docs/troubleshooting.md",
      "docs/host-setup.md",
      "docs/manual-operator.md",
      "docs/api.md",
      "docs/ownership.md",
      "docs/upgrading.md",
      "docs/glossary.md",
    ]) {
      expect(existsSync(path.resolve(file)), file).toBe(true);
      expect(readme(), `README missing link to ${file}`).toContain(file);
    }
  });
});
