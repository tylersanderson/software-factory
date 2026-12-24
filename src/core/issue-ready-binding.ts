import { createHash } from "node:crypto";
import type { FactoryConfig } from "./config.js";
import { compareIssueComments, type IssueComment } from "./issue-comments.js";
import { isRecord } from "./json-util.js";

export const ISSUE_READY_BINDING_MARKER = "sfactory:issue-ready-binding-v1";
export const ISSUE_READY_BINDING_KIND = "sfactory.issue-ready-binding";
export const ISSUE_SPEC_CANONICALIZATION = "sfactory-issue-spec-v1";

const REAPPROVAL_GUIDANCE =
  "review the current issue and re-run the interactive 'issue mark-ready' command";

export interface IssueReadyBindingRecord {
  schemaVersion: 1;
  kind: typeof ISSUE_READY_BINDING_KIND;
  issue: number;
  digestAlgorithm: "sha256";
  specDigest: string;
  specCanonicalization: typeof ISSUE_SPEC_CANONICALIZATION;
  readyEventCreatedAt: string;
  approvedBy: { actorLogin: string };
  recordedAt: string;
}

export interface IssueReadyBindingParse {
  marked: boolean;
  record?: IssueReadyBindingRecord;
  problem?: string;
}

export type IssueReadyBindingState =
  "matched" | "missing" | "malformed" | "stale" | "mismatch" | "unproven";

export interface IssueReadyBindingStatus {
  state: IssueReadyBindingState;
  algorithm: "sha256";
  canonicalization: typeof ISSUE_SPEC_CANONICALIZATION;
  currentDigest: string;
  bindingDigest?: string;
  bindingCommentId?: number;
  bindingCommentAuthorLogin?: string;
  bindingCommentCreatedAt?: string;
  bindingRecordedAt?: string;
  problem?: string;
}

export function digestIssueSpec(title: string, body = ""): string {
  const titleBytes = Buffer.byteLength(title, "utf8");
  const bodyBytes = Buffer.byteLength(body, "utf8");
  return createHash("sha256")
    .update(
      `${ISSUE_SPEC_CANONICALIZATION}\n${titleBytes}\n${title}\n${bodyBytes}\n${body}\n`,
      "utf8",
    )
    .digest("hex");
}

function validCompactToken(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function validTimestamp(value: unknown): value is string {
  return validCompactToken(value, 40) && !Number.isNaN(Date.parse(value));
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validReadyBindingRecord(
  value: unknown,
  issueNumber: number,
): value is IssueReadyBindingRecord {
  return (
    isRecord(value) &&
    value.schemaVersion === 1 &&
    value.kind === ISSUE_READY_BINDING_KIND &&
    value.issue === issueNumber &&
    value.digestAlgorithm === "sha256" &&
    validDigest(value.specDigest) &&
    value.specCanonicalization === ISSUE_SPEC_CANONICALIZATION &&
    validTimestamp(value.readyEventCreatedAt) &&
    isRecord(value.approvedBy) &&
    validCompactToken(value.approvedBy.actorLogin, 100) &&
    validTimestamp(value.recordedAt)
  );
}

export function makeIssueReadyBindingRecord(input: {
  issueNumber: number;
  title: string;
  body?: string;
  readyEventCreatedAt: string;
  actorLogin: string;
  recordedAt: string;
}): IssueReadyBindingRecord {
  return {
    schemaVersion: 1,
    kind: ISSUE_READY_BINDING_KIND,
    issue: input.issueNumber,
    digestAlgorithm: "sha256",
    specDigest: digestIssueSpec(input.title, input.body ?? ""),
    specCanonicalization: ISSUE_SPEC_CANONICALIZATION,
    readyEventCreatedAt: input.readyEventCreatedAt,
    approvedBy: { actorLogin: input.actorLogin },
    recordedAt: input.recordedAt,
  };
}

export function renderIssueReadyBindingComment(record: IssueReadyBindingRecord): string {
  return (
    `<!-- ${ISSUE_READY_BINDING_MARKER}\n${JSON.stringify(record)}\n-->\n\n` +
    `Software Factory ready specification binding: SHA-256 \`${record.specDigest}\` over the approved issue title and body. ` +
    "This integrity record is not a signature or proof that a human read the complete specification. " +
    "Do not create or edit it manually; a human operator renews it through the interactive `issue mark-ready` command.\n"
  );
}

export function parseIssueReadyBindingComment(
  body: string,
  issueNumber: number,
): IssueReadyBindingParse {
  const startToken = `<!-- ${ISSUE_READY_BINDING_MARKER}`;
  const first = body.indexOf(startToken);
  if (first < 0) return { marked: false };
  if (body.includes(startToken, first + startToken.length)) {
    return { marked: true, problem: "malformed ready binding comment: multiple binding markers" };
  }
  const end = body.indexOf("-->", first + startToken.length);
  if (end < 0)
    return { marked: true, problem: "malformed ready binding comment: missing marker end" };
  const payload = body.slice(first + startToken.length, end).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    return { marked: true, problem: "malformed ready binding comment: invalid JSON payload" };
  }
  if (!validReadyBindingRecord(parsed, issueNumber)) {
    return {
      marked: true,
      problem: "malformed ready binding comment: invalid ready binding record schema",
    };
  }
  return { marked: true, record: parsed };
}

function statusBase(
  title: string,
  body: string | undefined,
): Omit<IssueReadyBindingStatus, "state"> {
  return {
    algorithm: "sha256",
    canonicalization: ISSUE_SPEC_CANONICALIZATION,
    currentDigest: digestIssueSpec(title, body ?? ""),
  };
}

function withBindingFields(
  status: Omit<IssueReadyBindingStatus, "state">,
  comment: IssueComment,
  record: IssueReadyBindingRecord,
): Omit<IssueReadyBindingStatus, "state"> {
  return {
    ...status,
    bindingDigest: record.specDigest,
    bindingCommentId: comment.id,
    ...(comment.authorLogin ? { bindingCommentAuthorLogin: comment.authorLogin } : {}),
    ...(comment.createdAt ? { bindingCommentCreatedAt: comment.createdAt } : {}),
    bindingRecordedAt: record.recordedAt,
  };
}

function sameInstant(left: string, right: string): boolean {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  return Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime === rightTime;
}

export function evaluateIssueReadyBinding(input: {
  config: FactoryConfig;
  issueNumber: number;
  title: string;
  body?: string;
  readyEventCreatedAt?: string;
  comments: IssueComment[];
  commentsIncomplete?: boolean;
}): IssueReadyBindingStatus {
  const base = statusBase(input.title, input.body);
  if (input.commentsIncomplete) {
    return {
      ...base,
      state: "unproven",
      problem: `issue comment history is incomplete; the latest ready specification digest binding cannot be proven. A human operator must ${REAPPROVAL_GUIDANCE} after comment visibility is restored`,
    };
  }
  if (!input.readyEventCreatedAt || !validTimestamp(input.readyEventCreatedAt)) {
    return {
      ...base,
      state: "unproven",
      problem: `latest factory:ready labeling event has no valid timestamp, so no specification digest binding can be tied to it. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }

  const marked = input.comments
    .map((comment) => ({
      comment,
      parsed: parseIssueReadyBindingComment(comment.body, input.issueNumber),
    }))
    .filter((entry) => entry.parsed.marked)
    .sort((left, right) => compareIssueComments(left.comment, right.comment));
  if (marked.length === 0) {
    return {
      ...base,
      state: "missing",
      problem: `issue has no specification digest binding for the latest factory:ready event. This includes issues approved before digest binding existed; a human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }

  const approverBindings =
    input.config.security.readyApprovers.length > 0
      ? marked.filter(
          (entry) =>
            entry.comment.authorLogin &&
            input.config.security.readyApprovers.some(
              (login) => login.toLowerCase() === entry.comment.authorLogin!.toLowerCase(),
            ),
        )
      : [];
  const candidates = approverBindings.length > 0 ? approverBindings : marked;
  const latest = candidates.at(-1)!;
  if (!latest.parsed.record) {
    return {
      ...base,
      bindingCommentId: latest.comment.id,
      ...(latest.comment.authorLogin
        ? { bindingCommentAuthorLogin: latest.comment.authorLogin }
        : {}),
      state: "malformed",
      problem: `${latest.parsed.problem ?? "malformed ready binding comment: unable to parse latest record"}. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }

  const record = latest.parsed.record;
  const bound = withBindingFields(base, latest.comment, record);
  if (!latest.comment.authorLogin) {
    return {
      ...bound,
      state: "unproven",
      problem: `latest ready specification digest binding has no visible comment author. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }
  if (latest.comment.authorLogin.toLowerCase() !== record.approvedBy.actorLogin.toLowerCase()) {
    return {
      ...bound,
      state: "unproven",
      problem: `ready specification digest binding payload actor does not match its visible comment author. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }
  if (
    input.config.security.readyApprovers.length > 0 &&
    !input.config.security.readyApprovers.some(
      (login) => login.toLowerCase() === latest.comment.authorLogin!.toLowerCase(),
    )
  ) {
    return {
      ...bound,
      state: "unproven",
      problem: `ready specification digest binding author ${latest.comment.authorLogin} is not in security.readyApprovers. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }
  if (!sameInstant(record.readyEventCreatedAt, input.readyEventCreatedAt)) {
    return {
      ...bound,
      state: "stale",
      problem: `latest ready specification digest binding does not match the latest factory:ready labeling event. A human operator must ${REAPPROVAL_GUIDANCE}`,
    };
  }
  if (record.specDigest !== base.currentDigest) {
    return {
      ...bound,
      state: "mismatch",
      problem: `issue title/body digest does not match the latest factory:ready specification binding; review the issue and re-run the interactive 'issue mark-ready' command`,
    };
  }
  return { ...bound, state: "matched" };
}
