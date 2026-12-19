import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { CLI_BIN_NAME, JSON_TYPE_PREFIX, PACKAGE_NAME } from "../../src/core/package-meta.js";
import { mergeAgentsBlock } from "../../src/sync/merge-agents.js";

function read(file: string): string {
  return readFileSync(file, "utf8");
}

function markdownFiles(directory: string): string[] {
  const root = path.resolve(directory);
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(absolute);
  }
  return files.sort();
}

function sourceFiles(directory: string): string[] {
  const root = path.resolve(directory);
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
  }
  return files.sort();
}

describe("package and CLI naming invariants", () => {
  test("package.json, package-lock.json, package-meta constants, and release-utils stay in sync", () => {
    const packageJson = JSON.parse(read("package.json")) as {
      name: string;
      bin: Record<string, string>;
    };
    const lock = JSON.parse(read("package-lock.json")) as {
      name: string;
      packages: Record<string, { name?: string; bin?: Record<string, string> }>;
    };
    expect(packageJson.name).toBe(PACKAGE_NAME);
    expect(lock.name).toBe(PACKAGE_NAME);
    expect(lock.packages[""]?.name).toBe(PACKAGE_NAME);
    expect(Object.keys(packageJson.bin)).toEqual([CLI_BIN_NAME]);
    expect(packageJson.bin[CLI_BIN_NAME]).toBe("dist/cli.js");
    expect(lock.packages[""]?.bin?.[CLI_BIN_NAME]).toBe("dist/cli.js");
    expect(read("scripts/release-utils.mjs")).toContain(
      `export const PACKAGE_NAME = "${PACKAGE_NAME}";`,
    );
    expect(read("scripts/release-utils.d.mts")).toContain(
      `export const PACKAGE_NAME: "${PACKAGE_NAME}";`,
    );
  });

  test("no source file uses the retired scoped npm package name", () => {
    for (const file of [
      ...sourceFiles("src"),
      ...markdownFiles("docs"),
      ...markdownFiles("assets"),
      path.resolve("README.md"),
      path.resolve("CHANGELOG.md"),
    ]) {
      expect(read(file), `${file} must not reference the retired scoped package`).not.toContain(
        "@tylersanderson/software-factory",
      );
    }
  });

  test("no source file invokes the retired software-factory CLI binary", () => {
    for (const file of [
      ...sourceFiles("src"),
      ...markdownFiles("docs"),
      ...markdownFiles("assets"),
      ...markdownFiles("examples"),
      path.resolve("README.md"),
    ]) {
      const content = read(file);
      for (const subcommand of [
        "init",
        "doctor",
        "sync",
        "uninstall",
        "recover",
        "worktree",
        "issue",
        "pr",
        "labels",
        "port",
      ]) {
        expect(
          content.includes(`software-factory ${subcommand}`),
          `${file} must not invoke the retired software-factory CLI binary`,
        ).toBe(false);
      }
    }
  });

  test("JSON machine-contract type discriminators use the sfactory prefix", () => {
    expect(JSON_TYPE_PREFIX).toBe("sfactory");
    for (const file of sourceFiles("src")) {
      const content = read(file);
      expect(content, `${file} must not emit software-factory.* JSON types`).not.toMatch(
        /"software-factory\.[a-z-]+"/,
      );
    }
    expect(read("src/core/pr-approvals.ts")).toContain('"sfactory.pr-approval"');
  });

  test("generated AGENTS.md markers and hook identifiers use sfactory", () => {
    const merged = mergeAgentsBlock(null, "body");
    expect(merged).toContain("<!-- BEGIN sfactory -->");
    expect(merged).toContain("<!-- END sfactory -->");
    expect(merged).not.toContain("software-factory");
    const adapters = read("src/agents/adapters.ts");
    expect(adapters).toContain('"sfactory-guard"');
    expect(adapters).toContain('"sfactory-session-context"');
    expect(adapters).not.toContain("software-factory-guard");
    expect(adapters).not.toContain("software-factory-session-context");
  });

  test("skills and CLI documentation exercise the sfactory binary", () => {
    for (const file of markdownFiles("assets/skills")) {
      expect(read(file), `${file} must reference the sfactory CLI`).toContain("sfactory");
    }
    const cliDocs = read("docs/cli.md");
    expect(cliDocs).toContain("sfactory init");
    expect(cliDocs).toContain("sfactory doctor");
  });

  test("GitHub repository identity remains tylersanderson/software-factory", () => {
    const packageJson = JSON.parse(read("package.json")) as {
      repository: { url: string };
      homepage: string;
      bugs: string;
    };
    expect(packageJson.repository.url).toContain("github.com/tylersanderson/software-factory");
    expect(packageJson.homepage).toContain("github.com/tylersanderson/software-factory");
    expect(packageJson.bugs).toContain("github.com/tylersanderson/software-factory");
  });
});
