export interface RiskPathMatch {
  pattern: string;
  paths: string[];
}

export interface RiskAssessment {
  highRisk: boolean;
  matches: RiskPathMatch[];
}

function normalizePath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern: string): RegExp {
  const normalized = normalizePath(pattern);
  let source = "^";
  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i]!;
    if (char === "*") {
      if (normalized[i + 1] === "*") {
        source += ".*";
        i++;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`${source}$`);
}

export function pathMatchesRiskPattern(pattern: string, filePath: string): boolean {
  const normalizedPattern = normalizePath(pattern);
  const normalizedPath = normalizePath(filePath);
  if (!normalizedPattern || !normalizedPath) return false;
  if (!/[*?]/.test(normalizedPattern)) {
    if (pattern.replaceAll("\\", "/").endsWith("/")) {
      return (
        normalizedPath === normalizedPattern || normalizedPath.startsWith(`${normalizedPattern}/`)
      );
    }
    return normalizedPath === normalizedPattern;
  }
  return globToRegex(normalizedPattern).test(normalizedPath);
}

export function assessRiskPaths(filePaths: string[], patterns: string[]): RiskAssessment {
  const matches: RiskPathMatch[] = [];
  for (const pattern of patterns) {
    const paths = [
      ...new Set(filePaths.filter((filePath) => pathMatchesRiskPattern(pattern, filePath))),
    ].sort();
    if (paths.length > 0) matches.push({ pattern, paths });
  }
  return { highRisk: matches.length > 0, matches };
}
