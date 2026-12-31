import { describe, expect, test } from "vitest";
import {
  assertIssueImplementationAllowed,
  inspectIssueLifecycle,
  type IssueMetadata,
  type LabelEvent,
} from "../../src/core/lifecycle.js";
import {
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";
import type { IssueComment } from "../../src/core/issue-comments.js";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";
import { factoryErrorCode } from "../../src/core/errors.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

const readyCreatedAt = "2026-01-01T00:00:00Z";
const issue = (
  labels: string[],
  title = "example",
  body = "",
  updatedAt?: string,
): IssueMetadata => ({
  number: 42,
  title,
  body,
  labels,
  ...(updatedAt ? { updatedAt } : {}),
});
const readyEvent = (actor = "human", createdAt = readyCreatedAt): LabelEvent => ({
  event: "labeled",
  label: "factory:ready",
  actorLogin: actor,
  createdAt,
});

function readyBindingComment(options: {
  title?: string;
  body?: string;
  actorLogin?: string;
  id?: number;
  readyEventCreatedAt?: string;
  commentCreatedAt?: string;
}): IssueComment {
  const actorLogin = options.actorLogin ?? "human";
  const record = makeIssueReadyBindingRecord({
    issueNumber: 42,
    title: options.title ?? "example",
    body: options.body ?? "",
    readyEventCreatedAt: options.readyEventCreatedAt ?? readyCreatedAt,
    actorLogin,
    recordedAt: "2026-01-01T00:00:01Z",
  });
  return {
    id: options.id ?? 1,
    body: renderIssueReadyBindingComment(record),
    createdAt: options.commentCreatedAt ?? "2026-01-01T00:00:01Z",
    authorLogin: actorLogin,
  };
}

function validBindingComments(title = "example", body = ""): IssueComment[] {
  return [readyBindingComment({ title, body })];
}

describe("issue lifecycle inspection", () => {
  test("requires exactly one lifecycle label and a recorded ready event", () => {
    const config = validateConfig({});
    const valid = inspectIssueLifecycle(
      config,
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      validBindingComments(),
    );
    expect(valid.validLifecycleState).toBe(true);
    expect(valid.implementationAllowed).toBe(true);
    expect(valid.readyActor).toBe("human");
    expect(valid.readySpecBinding).toMatchObject({ state: "matched" });

    for (const labels of [
      [],
      ["factory:draft"],
      ["factory:in-review"],
      ["factory:failed"],
      ["factory:ready", "factory:draft"],
    ]) {
      const result = inspectIssueLifecycle(
        config,
        issue(labels),
        [readyEvent()],
        false,
        validBindingComments(),
      );
      expect(result.implementationAllowed, labels.join(",")).toBe(false);
    }
    expect(
      inspectIssueLifecycle(config, issue(["factory:ready"]), [], false, validBindingComments())
        .implementationAllowed,
    ).toBe(false);
  });

  test("reports editedAfterReady as an advisory signal that never blocks implementation", () => {
    const config = validateConfig({});
    const edited = issue(["factory:ready"], "example", "", "2026-01-02T00:00:00Z");
    const result = inspectIssueLifecycle(
      config,
      edited,
      [readyEvent("human", "2026-01-01T00:00:00Z")],
      false,
      validBindingComments(),
    );
    expect(result.editedAfterReady).toBe(true);
    expect(result.implementationAllowed).toBe(true);

    const fresh = issue(["factory:ready"], "example", "", "2026-01-01T00:00:00Z");
    expect(
      inspectIssueLifecycle(
        config,
        fresh,
        [readyEvent("human", "2026-01-02T00:00:00Z")],
        false,
        validBindingComments(),
      ).editedAfterReady,
    ).toBeUndefined();
    expect(
      inspectIssueLifecycle(
        config,
        issue(["factory:ready"]),
        [readyEvent()],
        false,
        validBindingComments(),
      ).editedAfterReady,
    ).toBeUndefined();
  });

  test("permits in-progress implementation when ready provenance and digest binding exist", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:in-progress"]),
      [readyEvent()],
      false,
      validBindingComments(),
    );
    expect(result.implementationAllowed).toBe(true);
  });

  test("requires a ready specification digest binding and fails closed for pre-migration issues", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      [],
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding).toMatchObject({ state: "missing" });
    expect(result.problems.join("\n")).toContain("no specification digest binding");
    expect(result.problems.join("\n")).toContain(
      "re-run the interactive 'issue mark-ready' command",
    );
  });

  test("digest match allows implementation and unrelated later comments do not invalidate it", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"], "example", "approved body"),
      [readyEvent()],
      false,
      [
        readyBindingComment({ body: "approved body" }),
        {
          id: 2,
          body: "a later ordinary comment",
          createdAt: "2026-01-03T00:00:00Z",
          authorLogin: "someone-else",
        },
      ],
    );
    expect(result.readySpecBinding).toMatchObject({ state: "matched" });
    expect(result.implementationAllowed).toBe(true);
  });

  test("a newer well-formed binding renews approval for the current title and body", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:in-progress"], "renamed issue", "revised body"),
      [readyEvent()],
      false,
      [
        readyBindingComment({ id: 1, title: "example", body: "old body" }),
        {
          id: 2,
          body: "ordinary intervening discussion",
          createdAt: "2026-01-02T00:00:00Z",
          authorLogin: "commenter",
        },
        readyBindingComment({
          id: 3,
          title: "renamed issue",
          body: "revised body",
          commentCreatedAt: "2026-01-03T00:00:00Z",
        }),
      ],
    );
    expect(result.readySpecBinding).toMatchObject({ state: "matched", bindingCommentId: 3 });
    expect(result.implementationAllowed).toBe(true);
  });

  test("a newer malformed marked binding fails closed instead of falling back to an older valid one", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      [
        readyBindingComment({ id: 1 }),
        {
          id: 2,
          body: "<!-- sfactory:issue-ready-binding-v1\nnot-json\n-->",
          createdAt: "2026-01-02T00:00:00Z",
          authorLogin: "human",
        },
      ],
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding).toMatchObject({ state: "malformed", bindingCommentId: 2 });
  });

  test("configured approvers prevent unauthorized marked comments from superseding a valid binding", () => {
    const config = validateConfig({ security: { readyApprovers: ["human"] } });
    const valid = readyBindingComment({ id: 1, actorLogin: "human" });
    const unauthorizedForge = readyBindingComment({
      id: 2,
      title: "forged title",
      actorLogin: "commenter",
      commentCreatedAt: "2026-01-02T00:00:00Z",
    });
    const unauthorizedMalformed: IssueComment = {
      id: 3,
      body: "<!-- sfactory:issue-ready-binding-v1\nnot-json\n-->",
      createdAt: "2026-01-03T00:00:00Z",
      authorLogin: "commenter",
    };

    for (const unauthorized of [unauthorizedForge, unauthorizedMalformed]) {
      const result = inspectIssueLifecycle(
        config,
        issue(["factory:ready"]),
        [readyEvent()],
        false,
        [valid, unauthorized],
      );
      expect(result.readySpecBinding).toMatchObject({ state: "matched", bindingCommentId: 1 });
      expect(result.implementationAllowed).toBe(true);
    }
  });

  test("configured approvers also constrain the visible binding author", () => {
    const result = inspectIssueLifecycle(
      validateConfig({ security: { readyApprovers: ["human"] } }),
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      [readyBindingComment({ actorLogin: "other-operator" })],
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding?.state).toBe("unproven");
    expect(result.problems.join("\n")).toContain("not in security.readyApprovers");
  });

  test("title and body changes after approval fail closed with operator re-approval guidance", () => {
    for (const changed of [
      issue(["factory:ready"], "changed title", "approved body"),
      issue(["factory:ready"], "example", "changed body"),
    ]) {
      const result = inspectIssueLifecycle(validateConfig({}), changed, [readyEvent()], false, [
        readyBindingComment({ body: "approved body" }),
      ]);
      expect(result.implementationAllowed).toBe(false);
      expect(result.readySpecBinding).toMatchObject({ state: "mismatch" });
      expect(result.problems.join("\n")).toContain("title/body digest does not match");
      expect(result.problems.join("\n")).toContain("review the issue and re-run");
    }
  });

  test("assertIssueImplementationAllowed refuses digest mismatch with ISSUE_LIFECYCLE_REFUSED", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"], "changed title", "approved body"),
      [readyEvent()],
      false,
      [readyBindingComment({ body: "approved body" })],
    );
    let code: string | undefined;
    try {
      assertIssueImplementationAllowed(result);
    } catch (error) {
      code = factoryErrorCode(error);
    }
    expect(code).toBe("ISSUE_LIFECYCLE_REFUSED");
    expect(() => assertIssueImplementationAllowed(result, "npm exec -- sfactory")).toThrow(
      "Next: refine the specification with the factory-spec workflow, then a human operator must run 'npm exec -- sfactory issue mark-ready 42'; do not mutate lifecycle labels directly.",
    );
  });

  test("a binding for an older ready event is stale", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent("human", "2026-01-02T00:00:00Z")],
      false,
      validBindingComments(),
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding).toMatchObject({ state: "stale" });
    expect(result.problems.join("\n")).toContain(
      "does not match the latest factory:ready labeling event",
    );
  });

  test("visible comment author must match the binding payload actor", () => {
    const comment = readyBindingComment({});
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      [{ ...comment, authorLogin: "different-author" }],
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding?.state).toBe("unproven");
    expect(result.problems.join("\n")).toContain("visible comment author");
  });

  test("uses the latest ready labeling event for freshness while the binding author supplies approval provenance", () => {
    const config = validateConfig({ security: { readyApprovers: ["HUMAN"] } });
    const events = [
      readyEvent("agent", "2026-01-01T00:00:00Z"),
      readyEvent("human", "2026-01-02T00:00:00Z"),
    ];
    expect(
      inspectIssueLifecycle(config, issue(["factory:ready"]), events, false, [
        readyBindingComment({ readyEventCreatedAt: "2026-01-02T00:00:00Z" }),
      ]).implementationAllowed,
    ).toBe(true);
    const relabeledByNonApprover = [
      readyEvent("human", "2026-01-01T00:00:00Z"),
      readyEvent("agent", "2026-01-02T00:00:00Z"),
    ];
    const renewed = inspectIssueLifecycle(
      config,
      issue(["factory:ready"]),
      relabeledByNonApprover,
      false,
      [readyBindingComment({ readyEventCreatedAt: "2026-01-02T00:00:00Z" })],
    );
    expect(renewed.readyActor).toBe("agent");
    expect(renewed.readyActorTrusted).toBe(false);
    expect(renewed.implementationAllowed).toBe(true);
  });

  test("empty readyApprovers makes label actor optional but does not remove ready-event or binding requirements", () => {
    const result = inspectIssueLifecycle(
      validateConfig({ security: { readyApprovers: [] } }),
      issue(["factory:ready"]),
      [{ event: "labeled", label: "factory:ready", createdAt: readyCreatedAt }],
      false,
      validBindingComments(),
    );
    expect(result.implementationAllowed).toBe(true);
    expect(result.readyActorTrusted).toBeUndefined();
  });

  test("missing historical label-event actor provenance does not block a matched allowlisted binding", () => {
    const result = inspectIssueLifecycle(
      validateConfig({ security: { readyApprovers: ["human"] } }),
      issue(["factory:ready"]),
      [{ event: "labeled", label: "factory:ready", createdAt: readyCreatedAt }],
      false,
      validBindingComments(),
    );
    expect(result.readyActorTrusted).toBe(false);
    expect(result.implementationAllowed).toBe(true);
  });

  test("incomplete event history fails closed even when a ready event is visible", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      true,
      validBindingComments(),
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.problems.join("\n")).toContain("event history is incomplete");
  });

  test("incomplete comment history fails closed because the latest binding cannot be proven", () => {
    const result = inspectIssueLifecycle(
      validateConfig({}),
      issue(["factory:ready"]),
      [readyEvent()],
      false,
      validBindingComments(),
      true,
    );
    expect(result.implementationAllowed).toBe(false);
    expect(result.readySpecBinding?.state).toBe("unproven");
    expect(result.problems.join("\n")).toContain("comment history is incomplete");
  });

  test("valid structured acceptance criteria expose ids without changing lifecycle eligibility", () => {
    const body = [
      "## Acceptance criteria",
      "",
      "```factory-acceptance-criteria",
      '[{"id":"ac-1","criterion":"The behavior is implemented.","verification":"test:unit"}]',
      "```",
    ].join("\n");
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body },
      [readyEvent()],
      false,
      validBindingComments("example", body),
    );
    expect(result.acceptanceCriteria).toEqual({
      state: "valid",
      ids: ["ac-1"],
      entries: [
        {
          id: "ac-1",
          criterion: "The behavior is implemented.",
          verification: "test:unit",
        },
      ],
    });
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });

  test("malformed structured acceptance criteria warn without blocking implementation", () => {
    const body = [
      "## Acceptance criteria",
      "",
      "```factory-acceptance-criteria",
      "not json",
      "```",
    ].join("\n");
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body },
      [readyEvent()],
      false,
      validBindingComments("example", body),
    );
    expect(result.acceptanceCriteria?.state).toBe("invalid");
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });

  test("an issue body without a structured block remains lifecycle-clean", () => {
    const body = "Prose acceptance criteria remain supported.";
    const result = inspectIssueLifecycle(
      validateConfig({}),
      { ...issue(["factory:ready"]), body },
      [readyEvent()],
      false,
      validBindingComments("example", body),
    );
    expect(result.acceptanceCriteria).toEqual({ state: "absent" });
    expect(result.implementationAllowed).toBe(true);
    expect(result.problems).toEqual([]);
  });
});
