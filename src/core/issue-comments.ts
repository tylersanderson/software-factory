import { FactoryError } from "./errors.js";
import { ghApiJson } from "./github-cli.js";
import { isRecord } from "./json-util.js";

export interface IssueComment {
  id: number;
  body: string;
  createdAt?: string;
  authorLogin?: string;
}

export function fetchIssueComments(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): { comments: IssueComment[]; incomplete: boolean } {
  const comments: IssueComment[] = [];
  let incomplete = false;
  for (let page = 1; page <= 100; page += 1) {
    const raw = ghApiJson(
      primaryRoot,
      remote,
      `issues/${issueNumber}/comments?per_page=100&page=${page}`,
      `comments for issue #${issueNumber}`,
    );
    if (!Array.isArray(raw)) {
      throw new FactoryError("GITHUB_API_ERROR", `invalid comment list for issue #${issueNumber}`);
    }
    for (const item of raw) {
      if (!isRecord(item) || typeof item.id !== "number" || typeof item.body !== "string") {
        continue;
      }
      comments.push({
        id: item.id,
        body: item.body,
        ...(typeof item.created_at === "string" ? { createdAt: item.created_at } : {}),
        ...(isRecord(item.user) && typeof item.user.login === "string"
          ? { authorLogin: item.user.login }
          : {}),
      });
    }
    if (raw.length < 100) break;
    if (page === 100) incomplete = true;
  }
  return { comments, incomplete };
}

export function compareIssueComments(left: IssueComment, right: IssueComment): number {
  const leftTime = left.createdAt ? Date.parse(left.createdAt) : Number.NaN;
  const rightTime = right.createdAt ? Date.parse(right.createdAt) : Number.NaN;
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  if (Number.isFinite(leftTime) !== Number.isFinite(rightTime)) {
    return Number.isFinite(leftTime) ? 1 : -1;
  }
  return left.id - right.id;
}
