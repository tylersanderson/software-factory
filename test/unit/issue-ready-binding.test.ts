import { describe, expect, test } from "vitest";
import {
  digestIssueSpec,
  makeIssueReadyBindingRecord,
  parseIssueReadyBindingComment,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";

describe("issue ready specification binding", () => {
  test("digest is deterministic and sensitive to both title and body", () => {
    const digest = digestIssueSpec("title", "body");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digestIssueSpec("title", "body")).toBe(digest);
    expect(digestIssueSpec("title!", "body")).not.toBe(digest);
    expect(digestIssueSpec("title", "body!")).not.toBe(digest);
    expect(digestIssueSpec("title", "")).not.toBe(digest);
  });

  test("length-prefixed encoding avoids concatenation ambiguity", () => {
    expect(digestIssueSpec("ab", "c")).not.toBe(digestIssueSpec("a", "bc"));
  });

  test("marked comment round-trips a valid binding record without issue text", () => {
    const record = makeIssueReadyBindingRecord({
      issueNumber: 42,
      title: "sensitive title",
      body: "sensitive body",
      readyEventCreatedAt: "2026-01-01T00:00:00Z",
      actorLogin: "human-operator",
      recordedAt: "2026-01-01T00:00:01Z",
    });
    const rendered = renderIssueReadyBindingComment(record);
    expect(rendered).not.toContain("sensitive title");
    expect(rendered).not.toContain("sensitive body");
    expect(parseIssueReadyBindingComment(rendered, 42)).toEqual({ marked: true, record });
  });

  test("parser rejects wrong-issue and malformed marked payloads", () => {
    const record = makeIssueReadyBindingRecord({
      issueNumber: 42,
      title: "title",
      body: "body",
      readyEventCreatedAt: "2026-01-01T00:00:00Z",
      actorLogin: "human-operator",
      recordedAt: "2026-01-01T00:00:01Z",
    });
    expect(parseIssueReadyBindingComment(renderIssueReadyBindingComment(record), 43)).toMatchObject(
      { marked: true },
    );
    expect(
      parseIssueReadyBindingComment(renderIssueReadyBindingComment(record), 43).record,
    ).toBeUndefined();
    expect(parseIssueReadyBindingComment("ordinary comment", 42)).toEqual({ marked: false });
  });
});
