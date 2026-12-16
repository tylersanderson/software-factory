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

export function renderWorktreeName(template: string, repoName: string, number: number): string {
  return template.replaceAll("{repo}", repoName).replaceAll("{number}", String(number));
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
