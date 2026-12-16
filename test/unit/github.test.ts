import { describe, expect, test } from "vitest";
import { githubRepoSpecFromRemoteUrl } from "../../src/core/github.js";

describe("githubRepoSpecFromRemoteUrl", () => {
  test.each([
    ["https://github.com/owner/repo.git", "owner/repo"],
    ["https://user@github.com/owner/repo", "owner/repo"],
    ["git@github.com:owner/repo.git", "owner/repo"],
    ["ssh://git@github.com/owner/repo.git", "owner/repo"],
    ["https://github.example.com/owner/repo.git", "github.example.com/owner/repo"],
  ])("parses %s", (url, expected) => {
    expect(githubRepoSpecFromRemoteUrl(url)).toBe(expected);
  });

  test.each(["not a url", "https://github.com/owner", "https://github.com/owner/repo/extra"])(
    "rejects unsupported remote URL %s",
    (url) => {
      expect(githubRepoSpecFromRemoteUrl(url)).toBeUndefined();
    },
  );
});
