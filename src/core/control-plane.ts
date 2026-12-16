const CONTROLLED_PREFIXES = [
  ".factory/",
  ".devin/",
  ".claude/",
  ".agents/",
  ".githooks/",
  ".windsurf/",
  ".cursor/",
  ".codex/",
  ".gemini/",
  ".kiro/",
  ".github/workflows/",
  ".github/actions/",
  ".circleci/",
  ".buildkite/",
  ".husky/",
  ".github/codeql/",
];

const CONTROLLED_EXACT = new Set([
  ".factory",
  ".devin",
  ".claude",
  ".agents",
  ".githooks",
  ".windsurf",
  ".cursor",
  ".codex",
  ".gemini",
  ".kiro",
  ".windsurfrules",
  ".cursorrules",
  ".github/copilot-instructions.md",
  ".github/codeowners",
  ".github/dependabot.yml",
  ".github/dependabot.yaml",
  ".pre-commit-config.yaml",
  "lefthook.yml",
  "lefthook.yaml",
  ".lefthook.yml",
  ".lefthook.yaml",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "bitbucket-pipelines.yml",
  "jenkinsfile",
  ".travis.yml",
]);

const INSTRUCTION_BASENAMES = new Set(["agents.md", "claude.md", "gemini.md"]);

export function normalizeControlPlanePath(filePath: string): string {
  return filePath
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .toLowerCase();
}

export function isControlPlanePath(filePath: string): boolean {
  const normalized = normalizeControlPlanePath(filePath);
  if (!normalized) return false;
  if (CONTROLLED_EXACT.has(normalized)) return true;
  if (CONTROLLED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  const basename = normalized.split("/").pop() ?? normalized;
  return INSTRUCTION_BASENAMES.has(basename);
}

export function findControlPlanePaths(filePaths: string[]): string[] {
  return [...new Set(filePaths.filter(isControlPlanePath))].sort();
}
