import { fakeGitHubApi, type FakeGitHubIssueComment } from "./fake-github-api.js";

export type FakeIssueComment = FakeGitHubIssueComment;

export function fakeGithubIssueApi(options: {
  issueNumber?: number;
  issueTitle?: string;
  issueBody?: string;
  issueLabels?: string[];
  issueEvents?: unknown[];
  issueComments?: FakeIssueComment[];
  includeReadyBinding?: boolean;
  injectCommentOnPost?: FakeIssueComment;
  metadataReadMutation?: { read: number; title?: string; body?: string };
  userLogin?: string;
}): string {
  const issueNumber = options.issueNumber ?? 42;
  const userLogin = options.userLogin ?? "human-operator";
  return fakeGitHubApi({
    statePath: ".fake-github-issue-state.json",
    userLogin,
    legacyIssueNumber: issueNumber,
    issues: [
      {
        number: issueNumber,
        title: options.issueTitle ?? "fixture issue",
        body: options.issueBody ?? "",
        labels: options.issueLabels ?? ["factory:ready"],
        events: options.issueEvents ?? [
          {
            event: "labeled",
            label: { name: "factory:ready" },
            actor: { login: userLogin },
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        comments: options.issueComments ?? [],
        includeReadyBinding: options.includeReadyBinding ?? true,
        ...(options.injectCommentOnPost
          ? { injectCommentOnPost: options.injectCommentOnPost }
          : {}),
        ...(options.metadataReadMutation
          ? { metadataReadMutation: options.metadataReadMutation }
          : {}),
      },
    ],
  });
}
