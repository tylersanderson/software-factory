import type { PathScopeConfig, PathScopesConfig } from "./config.js";

interface PathScopeEntry extends PathScopeConfig {
  prefix: string;
}

export interface PathScopeMatch {
  scope: PathScopeConfig;
  prefix: string;
  matchedFiles: string[];
}

export interface PathScopeSelection {
  fallback: boolean;
  scopes: PathScopeMatch[];
  unmatchedFiles: string[];
  changedFiles: string[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedScopeEntries(configuredScopes: PathScopesConfig): PathScopeEntry[] {
  return Object.entries(configuredScopes)
    .map(([prefix, scope]) => ({ ...scope, prefix }))
    .sort((left, right) => compareStrings(left.prefix, right.prefix));
}

function scopeMatchesFile(scope: PathScopeEntry, comparableFile: string): boolean {
  const prefix = scope.prefix.toLowerCase();
  return comparableFile === prefix || comparableFile.startsWith(`${prefix}/`);
}

export function selectPathScopes(
  configuredScopes: PathScopesConfig,
  files: string[],
): PathScopeSelection {
  const entries = sortedScopeEntries(configuredScopes);
  const changedFiles = [...new Set(files)].sort(compareStrings);
  const matched = new Map<string, PathScopeMatch>();
  const unmatchedFiles: string[] = [];

  for (const file of changedFiles) {
    const comparableFile = file.normalize("NFC").toLowerCase();
    let best: PathScopeEntry | undefined;
    for (const scope of entries) {
      if (!scopeMatchesFile(scope, comparableFile)) continue;
      if (!best || scope.prefix.length > best.prefix.length) best = scope;
    }
    if (!best) {
      unmatchedFiles.push(file);
      continue;
    }
    const existing = matched.get(best.prefix);
    if (existing) existing.matchedFiles.push(file);
    else {
      const scopeConfig: PathScopeConfig = {
        verifyCommand: best.verifyCommand,
        setupCommands: best.setupCommands,
      };
      matched.set(best.prefix, {
        scope: scopeConfig,
        prefix: best.prefix,
        matchedFiles: [file],
      });
    }
  }

  const scopes = entries
    .map((scope) => matched.get(scope.prefix))
    .filter((match): match is PathScopeMatch => match !== undefined);
  return {
    fallback: scopes.length === 0,
    scopes,
    unmatchedFiles,
    changedFiles,
  };
}
