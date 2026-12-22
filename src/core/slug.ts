import { validatePortableDirectoryName } from "./portable-path.js";

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

export function branchTypeFromLabels(labels: string[]): string {
  const normalized = new Set(labels.map((label) => label.toLowerCase()));
  if (normalized.has("bug")) return "fix";
  if (normalized.has("enhancement")) return "feat";
  return "chore";
}

export function issueBranchName(issueNumber: number, slug: string, prefix = "chore"): string {
  const normalizedSlug = slugify(slug) || "issue";
  const normalizedPrefix =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .replace(/^-+|-+$/g, "") || "chore";
  return `${normalizedPrefix}/issue-${issueNumber}-${normalizedSlug}`;
}

export function issueNumberFromBranch(branch: string): number | undefined {
  const match = /^[^/]+\/issue-([1-9]\d*)(?:-|$)/.exec(branch);
  if (!match) return undefined;
  const issueNumber = Number(match[1]);
  return Number.isSafeInteger(issueNumber) && issueNumber > 0 ? issueNumber : undefined;
}

export function renderWorktreeName(template: string, repoName: string, number: number): string {
  const rendered = template.replaceAll("{repo}", repoName).replaceAll("{number}", String(number));
  validatePortableDirectoryName(rendered, "rendered worktree directory name");
  return rendered;
}

export function issueWorktreeName(
  repoName: string,
  issueNumber: number,
  template = "{repo}-wt-{number}",
): string {
  return renderWorktreeName(template, repoName, issueNumber);
}

export function prWorktreeName(
  repoName: string,
  prNumber: number,
  template = "{repo}-wt-pr-{number}",
): string {
  return renderWorktreeName(template, repoName, prNumber);
}
