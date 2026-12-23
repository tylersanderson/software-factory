import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { inferCliPrefix } from "./cli-invocation.js";
import type { FactoryConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import { ghApiJson, ghApiMutation, ghUserLogin } from "./github-cli.js";
import { isRecord } from "./json-util.js";
import { writeFileAtomicBuffer } from "./worktree-state.js";

export const ISSUE_OWNERSHIP_MARKER = "sfactory:issue-ownership-v1";
export const ISSUE_OWNERSHIP_KIND = "sfactory.issue-ownership";

export interface IssueOwnershipOwner {
  actorLogin: string;
  sessionId: string;
}

export interface IssueOwnershipRecord {
  schemaVersion: 1;
  kind: typeof ISSUE_OWNERSHIP_KIND;
  issue: number;
  action: "fresh" | "takeover";
  owner: IssueOwnershipOwner;
  claimedAt: string;
}

export interface IssueOwnershipComment {
  id: number;
  body: string;
  createdAt?: string;
  authorLogin?: string;
}

export interface IssueOwnershipCommentParse {
  marked: boolean;
  record?: IssueOwnershipRecord;
  problem?: string;
}

export interface LocalIssueOwnershipMirror {
  schemaVersion: 1;
  issue: number;
  owner: IssueOwnershipOwner;
  claimedAt: string;
  commentId?: number;
}

export type LocalIssueOwnershipMirrorState =
  | { state: "absent" }
  | { state: "malformed"; problem: string }
  | { state: "present"; mirror: LocalIssueOwnershipMirror };

export interface IssueOwnershipInspection {
  state: "claimed" | "absent" | "ambiguous" | "unknown";
  legacyInProgress: boolean;
  continuity: "matching" | "different" | "unknown" | "not-applicable";
  localMirrorState: "present" | "absent" | "malformed";
  problems: string[];
  record?: IssueOwnershipRecord;
  commentId?: number;
  commentAuthorLogin?: string;
  requesterLogin?: string;
  actorMatch?: boolean;
  sessionMatch?: boolean;
  localMirror?: LocalIssueOwnershipMirror;
}

export type IssueClaimMode = "fresh" | "resume" | "takeover";

export interface IssueOwnershipClaimResult {
  mode: IssueClaimMode;
  outcome: "recorded" | "continued";
  owner: IssueOwnershipOwner;
  commentId?: number;
}

function validCompactToken(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function validOwner(value: unknown): value is IssueOwnershipOwner {
  return (
    isRecord(value) &&
    validCompactToken(value.actorLogin, 100) &&
    validCompactToken(value.sessionId, 100)
  );
}

function validOwnershipRecord(value: unknown, issueNumber: number): value is IssueOwnershipRecord {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== 1) return false;
  if (value.kind !== ISSUE_OWNERSHIP_KIND) return false;
  if (value.issue !== issueNumber) return false;
  if (value.action !== "fresh" && value.action !== "takeover") return false;
  if (!validOwner(value.owner)) return false;
  if (!validCompactToken(value.claimedAt, 40) || Number.isNaN(Date.parse(value.claimedAt))) {
    return false;
  }
  return true;
}

export function renderIssueOwnershipComment(record: IssueOwnershipRecord): string {
  return (
    `<!-- ${ISSUE_OWNERSHIP_MARKER}\n${JSON.stringify(record)}\n-->\n\n` +
    `Software Factory implementation ownership: \`${record.owner.actorLogin}\` / session \`${record.owner.sessionId}\` (${record.action}). ` +
    "This cooperative handoff record is not readiness approval, authorization, author trust, or merge eligibility. " +
    "If this owner is unavailable, use the documented explicit takeover handoff rather than editing GitHub assignments or issue text.\n"
  );
}

export function parseIssueOwnershipComment(
  body: string,
  issueNumber: number,
): IssueOwnershipCommentParse {
  const startToken = `<!-- ${ISSUE_OWNERSHIP_MARKER}`;
  const first = body.indexOf(startToken);
  if (first < 0) return { marked: false };
  if (body.includes(startToken, first + startToken.length)) {
    return { marked: true, problem: "malformed ownership comment: multiple ownership markers" };
  }
  const end = body.indexOf("-->", first + startToken.length);
  if (end < 0) return { marked: true, problem: "malformed ownership comment: missing marker end" };
  const payload = body.slice(first + startToken.length, end).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    return { marked: true, problem: "malformed ownership comment: invalid JSON payload" };
  }
  if (!validOwnershipRecord(parsed, issueNumber)) {
    return {
      marked: true,
      problem: "malformed ownership comment: invalid ownership record schema",
    };
  }
  return { marked: true, record: parsed };
}

function compareComments(left: IssueOwnershipComment, right: IssueOwnershipComment): number {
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

function sameOwner(left: IssueOwnershipOwner, right: IssueOwnershipOwner): boolean {
  return (
    left.actorLogin.toLowerCase() === right.actorLogin.toLowerCase() &&
    left.sessionId === right.sessionId
  );
}

export function inspectIssueOwnership(input: {
  issueNumber: number;
  comments: IssueOwnershipComment[];
  commentsIncomplete?: boolean;
  lifecycleLabels: string[];
  requesterLogin?: string;
  localMirror: LocalIssueOwnershipMirrorState;
}): IssueOwnershipInspection {
  const inProgress = input.lifecycleLabels.includes("factory:in-progress");
  const localMirrorState = input.localMirror.state;
  const localMirror = input.localMirror.state === "present" ? input.localMirror.mirror : undefined;
  const base = {
    legacyInProgress: false,
    continuity: "not-applicable" as const,
    localMirrorState,
    ...(input.requesterLogin ? { requesterLogin: input.requesterLogin } : {}),
    ...(localMirror ? { localMirror } : {}),
  };
  if (input.commentsIncomplete) {
    return {
      ...base,
      state: "unknown",
      problems: ["issue comment history is incomplete; latest ownership record cannot be proven"],
    };
  }
  const marked = input.comments
    .map((comment) => ({
      comment,
      parsed: parseIssueOwnershipComment(comment.body, input.issueNumber),
    }))
    .filter((entry) => entry.parsed.marked)
    .sort((left, right) => compareComments(left.comment, right.comment));
  if (marked.length === 0) {
    return { ...base, legacyInProgress: inProgress, state: "absent", problems: [] };
  }
  const latest = marked.at(-1)!;
  if (!latest.parsed.record) {
    return {
      ...base,
      state: "ambiguous",
      ...(latest.comment.id ? { commentId: latest.comment.id } : {}),
      ...(latest.comment.authorLogin ? { commentAuthorLogin: latest.comment.authorLogin } : {}),
      problems: [
        latest.parsed.problem ?? "malformed ownership comment: unable to parse latest record",
      ],
    };
  }

  const problems: string[] = [];
  const actorMatch = input.requesterLogin
    ? input.requesterLogin.toLowerCase() === latest.parsed.record.owner.actorLogin.toLowerCase()
    : undefined;
  const sessionMatch = localMirror
    ? sameOwner(localMirror.owner, latest.parsed.record.owner)
    : undefined;
  if (actorMatch === undefined) {
    problems.push("current gh actor is unavailable; ownership continuity cannot be proven");
  }
  if (sessionMatch === undefined) {
    problems.push(
      localMirrorState === "malformed"
        ? "local ownership mirror is malformed; ownership continuity cannot be proven"
        : "no local ownership mirror exists in this checkout; ownership continuity cannot be proven",
    );
  }
  const continuity =
    actorMatch === false || sessionMatch === false
      ? "different"
      : actorMatch === true && sessionMatch === true
        ? "matching"
        : "unknown";
  return {
    ...base,
    state: "claimed",
    continuity,
    record: latest.parsed.record,
    commentId: latest.comment.id,
    ...(latest.comment.authorLogin ? { commentAuthorLogin: latest.comment.authorLogin } : {}),
    ...(actorMatch !== undefined ? { actorMatch } : {}),
    ...(sessionMatch !== undefined ? { sessionMatch } : {}),
    problems,
  };
}

export function fetchIssueOwnershipComments(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): { comments: IssueOwnershipComment[]; incomplete: boolean } {
  const comments: IssueOwnershipComment[] = [];
  let incomplete = false;
  for (let page = 1; page <= 100; page += 1) {
    const raw = ghApiJson(
      primaryRoot,
      remote,
      `issues/${issueNumber}/comments?per_page=100&page=${page}`,
      `ownership comments for issue #${issueNumber}`,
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

export function issueOwnershipMirrorPath(primaryRoot: string, issueNumber: number): string {
  return path.join(primaryRoot, ".factory", "issue-ownership", `${issueNumber}.json`);
}

function validMirror(value: unknown, issueNumber: number): value is LocalIssueOwnershipMirror {
  return (
    isRecord(value) &&
    value.schemaVersion === 1 &&
    value.issue === issueNumber &&
    validOwner(value.owner) &&
    validCompactToken(value.claimedAt, 40) &&
    !Number.isNaN(Date.parse(value.claimedAt)) &&
    (value.commentId === undefined ||
      (typeof value.commentId === "number" &&
        Number.isFinite(value.commentId) &&
        Number.isInteger(value.commentId) &&
        value.commentId > 0))
  );
}

export function readIssueOwnershipMirror(
  primaryRoot: string,
  issueNumber: number,
): LocalIssueOwnershipMirrorState {
  const mirrorPath = issueOwnershipMirrorPath(primaryRoot, issueNumber);
  try {
    if (!existsSync(mirrorPath)) return { state: "absent" };
    if (lstatSync(mirrorPath).isSymbolicLink()) {
      return { state: "malformed", problem: "ownership mirror is a symlink" };
    }
    const parsed = JSON.parse(readFileSync(mirrorPath, "utf8")) as unknown;
    if (!validMirror(parsed, issueNumber)) {
      return { state: "malformed", problem: "ownership mirror schema is invalid" };
    }
    return { state: "present", mirror: parsed };
  } catch (error) {
    return {
      state: "malformed",
      problem: error instanceof Error ? error.message : "unable to read ownership mirror",
    };
  }
}

function writeIssueOwnershipMirror(
  primaryRoot: string,
  issueNumber: number,
  mirror: Omit<LocalIssueOwnershipMirror, "schemaVersion" | "issue">,
): void {
  writeFileAtomicBuffer(
    issueOwnershipMirrorPath(primaryRoot, issueNumber),
    Buffer.from(
      `${JSON.stringify({ schemaVersion: 1, issue: issueNumber, ...mirror }, null, 2)}\n`,
    ),
  );
}

export function loadIssueOwnershipInspection(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
  lifecycleLabels: string[],
): IssueOwnershipInspection {
  const localMirror = readIssueOwnershipMirror(primaryRoot, issueNumber);
  const requesterLogin = ghUserLogin(primaryRoot);
  try {
    const fetched = fetchIssueOwnershipComments(primaryRoot, issueNumber, config.provider.remote);
    return inspectIssueOwnership({
      issueNumber,
      comments: fetched.comments,
      commentsIncomplete: fetched.incomplete,
      lifecycleLabels,
      ...(requesterLogin ? { requesterLogin } : {}),
      localMirror,
    });
  } catch (error) {
    const inspection = inspectIssueOwnership({
      issueNumber,
      comments: [],
      commentsIncomplete: true,
      lifecycleLabels,
      ...(requesterLogin ? { requesterLogin } : {}),
      localMirror,
    });
    inspection.problems.unshift(
      `unable to load issue ownership comments: ${error instanceof Error ? error.message : String(error)}`,
    );
    return inspection;
  }
}

function takeoverCommand(primaryRoot: string, issueNumber: number): string {
  return `${inferCliPrefix(primaryRoot)} issue transition ${issueNumber} --to factory:in-progress --claim takeover`;
}

export function issueClaimModeProblem(
  inspection: IssueOwnershipInspection,
  mode: IssueClaimMode,
  primaryRoot: string,
  issueNumber: number,
): string | null {
  const takeover = takeoverCommand(primaryRoot, issueNumber);
  if (mode === "fresh") {
    if (inspection.state === "absent" && !inspection.legacyInProgress) return null;
    if (inspection.state === "absent") {
      return `issue #${issueNumber} is already factory:in-progress but has no recorded owner; use the explicit handoff command '${takeover}' instead of silently assigning it`;
    }
    if (inspection.state === "claimed") {
      return `issue #${issueNumber} already has recorded ownership; use --claim resume only when inspection reports matching continuity, or '${takeover}' after the handoff is intentional`;
    }
    if (inspection.state === "ambiguous") {
      return `issue #${issueNumber} ownership metadata is ambiguous (${inspection.problems.join("; ")}); use '${takeover}' only after reviewing the handoff`;
    }
    return `issue #${issueNumber} ownership is unknown (${inspection.problems.join("; ")}); inspect GitHub before claiming work`;
  }
  if (mode === "resume") {
    if (inspection.state === "claimed" && inspection.continuity === "matching") return null;
    if (inspection.state === "claimed") {
      return `recorded ownership for issue #${issueNumber} does not match this requesting actor/session or cannot be proven locally; stop rather than silently reusing the worktree. If the former owner is unavailable, use '${takeover}'`;
    }
    if (inspection.state === "absent" && inspection.legacyInProgress) {
      return `issue #${issueNumber} is a legacy unowned in-progress issue; use '${takeover}' to establish ownership explicitly`;
    }
    if (inspection.state === "absent") {
      return `issue #${issueNumber} has no recorded owner; use --claim fresh for new work`;
    }
    if (inspection.state === "ambiguous") {
      return `issue #${issueNumber} ownership metadata is ambiguous (${inspection.problems.join("; ")}); use '${takeover}' only after reviewing the handoff`;
    }
    return `issue #${issueNumber} ownership is unknown (${inspection.problems.join("; ")}); inspect GitHub before resuming work`;
  }
  if (inspection.state === "unknown") {
    return `issue #${issueNumber} ownership is unknown (${inspection.problems.join("; ")}); takeover is refused because the current shared record cannot be proven`;
  }
  if (inspection.state === "absent" && !inspection.legacyInProgress) {
    return `issue #${issueNumber} has no existing or legacy claim; use --claim fresh instead`;
  }
  return null;
}

function commentIdFromMutationResponse(response: unknown): number | undefined {
  return isRecord(response) && typeof response.id === "number" ? response.id : undefined;
}

export function recordIssueOwnershipClaim(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
  lifecycleLabels: string[],
  mode: "fresh" | "takeover",
): IssueOwnershipClaimResult {
  const before = loadIssueOwnershipInspection(primaryRoot, issueNumber, config, lifecycleLabels);
  const problem = issueClaimModeProblem(before, mode, primaryRoot, issueNumber);
  if (problem) throw new FactoryError("ISSUE_OWNERSHIP_REFUSED", problem);
  const actorLogin = ghUserLogin(primaryRoot);
  if (!actorLogin) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to determine the requesting GitHub actor for issue #${issueNumber} ownership`,
    );
  }
  const owner = { actorLogin, sessionId: randomUUID() };
  const record: IssueOwnershipRecord = {
    schemaVersion: 1,
    kind: ISSUE_OWNERSHIP_KIND,
    issue: issueNumber,
    action: mode,
    owner,
    claimedAt: new Date().toISOString(),
  };
  const response = ghApiMutation(
    primaryRoot,
    config.provider.remote,
    `issues/${issueNumber}/comments`,
    "POST",
    [`body=${renderIssueOwnershipComment(record)}`],
    `unable to record issue #${issueNumber} ownership through the GitHub API`,
  );
  const commentId = commentIdFromMutationResponse(response);
  writeIssueOwnershipMirror(primaryRoot, issueNumber, {
    owner,
    claimedAt: record.claimedAt,
    ...(commentId !== undefined ? { commentId } : {}),
  });
  const after = loadIssueOwnershipInspection(primaryRoot, issueNumber, config, lifecycleLabels);
  if (
    after.state !== "claimed" ||
    !after.record ||
    !sameOwner(after.record.owner, owner) ||
    after.continuity !== "matching"
  ) {
    throw new FactoryError(
      "ISSUE_OWNERSHIP_REFUSED",
      `issue #${issueNumber} ownership could not be confirmed as the latest shared record after writing it; another session may have claimed the issue concurrently. Stop and inspect the issue before retrying or using '${takeoverCommand(primaryRoot, issueNumber)}'`,
    );
  }
  return { mode, outcome: "recorded", owner, ...(commentId !== undefined ? { commentId } : {}) };
}

export function continuedIssueOwnershipClaim(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
  lifecycleLabels: string[],
): IssueOwnershipClaimResult {
  const inspection = loadIssueOwnershipInspection(
    primaryRoot,
    issueNumber,
    config,
    lifecycleLabels,
  );
  const problem = issueClaimModeProblem(inspection, "resume", primaryRoot, issueNumber);
  if (problem) throw new FactoryError("ISSUE_OWNERSHIP_REFUSED", problem);
  if (!inspection.record) {
    throw new FactoryError(
      "ISSUE_OWNERSHIP_REFUSED",
      `issue #${issueNumber} ownership is absent; use --claim fresh for new work`,
    );
  }
  return {
    mode: "resume",
    outcome: "continued",
    owner: inspection.record.owner,
    ...(inspection.commentId !== undefined ? { commentId: inspection.commentId } : {}),
  };
}

export function assertIssueOwnershipAllowsWorktree(
  primaryRoot: string,
  issueNumber: number,
  inspection: IssueOwnershipInspection,
): void {
  if (inspection.state === "claimed" && inspection.continuity === "matching") return;
  const takeover = takeoverCommand(primaryRoot, issueNumber);
  const fresh = `${inferCliPrefix(primaryRoot)} issue transition ${issueNumber} --to factory:in-progress --claim fresh`;
  if (inspection.state === "claimed") {
    throw new FactoryError(
      "ISSUE_OWNERSHIP_REFUSED",
      `issue #${issueNumber} is owned by ${inspection.record?.owner.actorLogin ?? "another actor"} in session ${inspection.record?.owner.sessionId ?? "unknown"}, which does not match this requesting actor/session. Stop rather than silently reusing the worktree. If the former owner is unavailable, use '${takeover}'; takeover does not discard local changes or rewrite the branch.`,
    );
  }
  if (inspection.state === "absent") {
    if (inspection.legacyInProgress) {
      throw new FactoryError(
        "ISSUE_OWNERSHIP_REFUSED",
        `issue #${issueNumber} is a legacy unowned in-progress issue. Use '${takeover}' before reusing or creating its worktree; takeover does not discard local changes or rewrite the branch.`,
      );
    }
    throw new FactoryError(
      "ISSUE_OWNERSHIP_REFUSED",
      `issue #${issueNumber} has no recorded implementation owner. Use '${fresh}' before creating its worktree so other sessions can distinguish owned work.`,
    );
  }
  if (inspection.state === "ambiguous") {
    throw new FactoryError(
      "ISSUE_OWNERSHIP_REFUSED",
      `issue #${issueNumber} ownership metadata is ambiguous (${inspection.problems.join("; ")}). Stop rather than silently reusing the worktree; after reviewing the handoff, use '${takeover}'.`,
    );
  }
  throw new FactoryError(
    "ISSUE_OWNERSHIP_REFUSED",
    `issue #${issueNumber} ownership is unknown (${inspection.problems.join("; ")}); refusing worktree reuse because the current shared record cannot be proven`,
  );
}
