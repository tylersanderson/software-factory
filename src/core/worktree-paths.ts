import path from "node:path";
import { realpathSync } from "node:fs";
import type { FactoryConfig } from "./config.js";

function realPathSafe(target: string): string {
  try {
    return path.normalize(realpathSync.native(target));
  } catch {
    return path.normalize(target);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function templatePattern(template: string, repoName: string): RegExp {
  const escaped = escapeRegExp(template)
    .replaceAll(escapeRegExp("{repo}"), () => escapeRegExp(repoName))
    .replaceAll(escapeRegExp("{number}"), () => "\\d+");
  return new RegExp(`^${escaped}$`);
}

export function factoryNamePattern(template: string, repoName: string): RegExp {
  return templatePattern(template, repoName);
}

export function factoryWorktreeParent(primaryRoot: string, config: FactoryConfig): string {
  return realPathSafe(path.resolve(primaryRoot, config.layout.worktreeParent));
}

export function isFactoryWorktreeBasename(
  basename: string,
  primaryRoot: string,
  config: FactoryConfig,
): boolean {
  const repoName = path.basename(primaryRoot);
  return (
    templatePattern(config.layout.issueName, repoName).test(basename) ||
    templatePattern(config.layout.prName, repoName).test(basename)
  );
}

export function parseFactoryWorktreeName(
  template: string,
  repoName: string,
  basename: string,
): number | null {
  const escaped = escapeRegExp(template)
    .replaceAll(escapeRegExp("{repo}"), () => escapeRegExp(repoName))
    .replaceAll(escapeRegExp("{number}"), () => "(\\d+)");
  const match = new RegExp(`^${escaped}$`).exec(basename);
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) && number >= 1 ? number : null;
}

export function isFactoryPrWorktreePath(
  candidate: string,
  primaryRoot: string,
  config: FactoryConfig,
): boolean {
  const parent = realPathSafe(path.resolve(primaryRoot, config.layout.worktreeParent));
  const resolved = realPathSafe(path.resolve(candidate));
  const repoName = path.basename(primaryRoot);
  const pattern = templatePattern(config.layout.prName, repoName);
  let current = resolved;
  for (;;) {
    if (realPathSafe(path.dirname(current)) === parent && pattern.test(path.basename(current))) {
      return true;
    }
    const next = path.dirname(current);
    if (next === current) return false;
    // Only descend out of paths beneath the configured parent; unrelated paths cannot become factory paths.
    const relative = path.relative(parent, current);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return false;
    current = next;
  }
}
