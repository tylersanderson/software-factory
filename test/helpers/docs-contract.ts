import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { expectCliSuccess, runCli } from "./cli.js";

export function readme(): string {
  return readFileSync(path.resolve("README.md"), "utf8");
}

export function canonicalUsage(value: string): string {
  return value
    .replaceAll("[", "")
    .replaceAll("]", "")
    .replaceAll("<issue-number>", "<issue>")
    .replaceAll("<pr-number>", "<pr>");
}

export function markdownFiles(directory: string): string[] {
  const root = path.resolve(directory);
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(absolute);
  }
  return files.sort();
}

export function expectRelativeMarkdownLinksExist(file: string): void {
  const content = readFileSync(file, "utf8");
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = match[1]!.trim();
    if (
      rawTarget.startsWith("http://") ||
      rawTarget.startsWith("https://") ||
      rawTarget.startsWith("mailto:") ||
      rawTarget.startsWith("#")
    ) {
      continue;
    }
    const target = rawTarget.split("#")[0]!;
    if (!target) continue;
    expect(
      existsSync(path.resolve(path.dirname(file), target)),
      `${file} has broken relative link ${rawTarget}`,
    ).toBe(true);
  }
}

export function cliHelp(): string {
  const sections = [];
  for (const args of [
    ["--help"],
    ["help", "worktree"],
    ["help", "issue"],
    ["help", "pr"],
    ["help", "labels"],
    ["help", "port"],
    ["help", "context"],
    ["help", "skill"],
    ["help", "audit"],
  ]) {
    const result = runCli(args, process.cwd());
    expectCliSuccess(result);
    sections.push(result.stdout);
  }
  return sections.join("\n");
}
