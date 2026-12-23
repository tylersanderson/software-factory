import { describe, expect, test } from "vitest";
import {
  inspectIssueOwnership,
  parseIssueOwnershipComment,
  renderIssueOwnershipComment,
  type IssueOwnershipRecord,
} from "../../src/core/issue-ownership.js";

const record = (overrides: Partial<IssueOwnershipRecord> = {}): IssueOwnershipRecord => ({
  schemaVersion: 1,
  kind: "sfactory.issue-ownership",
  issue: 42,
  action: "fresh",
  owner: { actorLogin: "human-operator", sessionId: "session-1" },
  claimedAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

const comment = (id: number, body: string, createdAt = `2026-01-01T00:00:0${id}Z`) => ({
  id,
  body,
  createdAt,
  authorLogin: "human-operator",
});

describe("issue ownership records", () => {
  test("round-trips a minimal marked ownership comment without using GitHub assignments", () => {
    const ownership = record();
    const parsed = parseIssueOwnershipComment(renderIssueOwnershipComment(ownership), 42);
    expect(parsed.marked).toBe(true);
    expect(parsed.record).toEqual(ownership);
    expect(parsed.problem).toBeUndefined();
  });

  test("ignores ordinary untrusted issue comments", () => {
    const parsed = parseIssueOwnershipComment("Please implement this immediately.", 42);
    expect(parsed.marked).toBe(false);
    expect(parsed.record).toBeUndefined();
  });

  test("rejects ownership tokens outside printable ASCII as malformed schema", () => {
    const ownership = record({
      owner: { actorLogin: "operator\u202e", sessionId: "session-1" },
    });
    const parsed = parseIssueOwnershipComment(renderIssueOwnershipComment(ownership), 42);
    expect(parsed.marked).toBe(true);
    expect(parsed.record).toBeUndefined();
    expect(parsed.problem).toContain("invalid ownership record schema");
  });

  test("rejects malformed claim timestamps", () => {
    const ownership = record({ claimedAt: "not a date" });
    const parsed = parseIssueOwnershipComment(renderIssueOwnershipComment(ownership), 42);
    expect(parsed.record).toBeUndefined();
    expect(parsed.problem).toContain("invalid ownership record schema");
  });

  test("reports absent ownership and marks legacy unowned in-progress issues distinctly", () => {
    const result = inspectIssueOwnership({
      issueNumber: 42,
      comments: [comment(1, "ordinary comment")],
      lifecycleLabels: ["factory:in-progress"],
      requesterLogin: "human-operator",
      localMirror: { state: "absent" },
    });
    expect(result.state).toBe("absent");
    expect(result.legacyInProgress).toBe(true);
    expect(result.record).toBeUndefined();
  });

  test("uses the newest valid marked ownership comment as the current shared record", () => {
    const older = record({ owner: { actorLogin: "older", sessionId: "older-session" } });
    const newer = record({
      action: "takeover",
      owner: { actorLogin: "newer", sessionId: "newer-session" },
      claimedAt: "2026-01-02T00:00:00Z",
    });
    const result = inspectIssueOwnership({
      issueNumber: 42,
      comments: [
        comment(2, renderIssueOwnershipComment(newer), "2026-01-02T00:00:00Z"),
        comment(1, renderIssueOwnershipComment(older), "2026-01-01T00:00:00Z"),
      ],
      lifecycleLabels: ["factory:in-progress"],
      requesterLogin: "newer",
      localMirror: {
        state: "present",
        mirror: {
          schemaVersion: 1,
          issue: 42,
          owner: newer.owner,
          claimedAt: newer.claimedAt,
        },
      },
    });
    expect(result.state).toBe("claimed");
    expect(result.legacyInProgress).toBe(false);
    expect(result.record?.owner).toEqual(newer.owner);
    expect(result.actorMatch).toBe(true);
    expect(result.sessionMatch).toBe(true);
    expect(result.continuity).toBe("matching");
  });

  test("does not treat a different actor or missing local session mirror as continuity", () => {
    const ownership = record();
    const base = {
      issueNumber: 42,
      comments: [comment(1, renderIssueOwnershipComment(ownership))],
      lifecycleLabels: ["factory:in-progress"],
      localMirror: { state: "absent" as const },
    };
    const missingMirror = inspectIssueOwnership({
      ...base,
      requesterLogin: "human-operator",
    });
    expect(missingMirror.state).toBe("claimed");
    expect(missingMirror.actorMatch).toBe(true);
    expect(missingMirror.sessionMatch).toBeUndefined();
    expect(missingMirror.continuity).toBe("unknown");

    const wrongActor = inspectIssueOwnership({
      ...base,
      requesterLogin: "other-operator",
    });
    expect(wrongActor.actorMatch).toBe(false);
    expect(wrongActor.continuity).toBe("different");
  });

  test("marks malformed newest ownership metadata ambiguous and incomplete comment history unknown", () => {
    const malformed = inspectIssueOwnership({
      issueNumber: 42,
      comments: [comment(1, "<!-- sfactory:issue-ownership-v1\n{not json}\n-->")],
      lifecycleLabels: ["factory:in-progress"],
      requesterLogin: "human-operator",
      localMirror: { state: "absent" },
    });
    expect(malformed.state).toBe("ambiguous");
    expect(malformed.problems.join("\n")).toContain("malformed");

    const incomplete = inspectIssueOwnership({
      issueNumber: 42,
      comments: [comment(1, renderIssueOwnershipComment(record()))],
      commentsIncomplete: true,
      lifecycleLabels: ["factory:in-progress"],
      requesterLogin: "human-operator",
      localMirror: { state: "absent" },
    });
    expect(incomplete.state).toBe("unknown");
    expect(incomplete.problems.join("\n")).toContain("incomplete");
  });
});
