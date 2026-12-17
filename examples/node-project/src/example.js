export function normalizeIssueTitle(value) {
  return value.trim().replaceAll(/\s+/g, " ");
}
