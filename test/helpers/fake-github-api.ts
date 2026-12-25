import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DiagnosticCategory,
  ModuleKind,
  ScriptTarget,
  flattenDiagnosticMessageText,
  transpileModule,
} from "typescript";
import {
  ISSUE_READY_BINDING_MARKER,
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";
import type {
  FakeGitHubDispatcherBranchProtection,
  FakeGitHubDispatcherCheckRun,
  FakeGitHubDispatcherCollectionInput,
  FakeGitHubDispatcherCommitStatus,
  FakeGitHubDispatcherConfig,
  FakeGitHubDispatcherEndpointOverride,
  FakeGitHubDispatcherIssueComment,
  FakeGitHubDispatcherMutation,
  FakeGitHubDispatcherIssue,
  FakeGitHubDispatcherPull,
  FakeGitHubDispatcherState,
  FakeGitHubDispatcherWorkflowRun,
} from "./fake-github-api-dispatcher.js";

export const FAKE_GITHUB_HEAD_SHA = "__FAKE_GITHUB_HEAD_SHA__";
export const GITHUB_ACTIONS_APP_ID = 15368;

export interface FakeGitHubCollectionOptions {
  alwaysFullPages?: boolean;
  totalCount?: number;
}

export interface FakeGitHubCollection<T> extends FakeGitHubCollectionOptions {
  items: T[];
}

export type FakeGitHubCollectionInput<T> = T[] | FakeGitHubCollection<T>;

export function fakeGitHubCollection<T>(
  items: T[],
  options: FakeGitHubCollectionOptions = {},
): FakeGitHubCollection<T> {
  return { items, ...options };
}

export type FakeGitHubFileInput =
  | string
  | {
      filename?: string;
      path?: string;
      previousFilename?: string;
      previous_filename?: string;
      status?: string;
    };

export interface FakeGitHubPullRequestInput {
  number: number;
  title?: string;
  state?: "open" | "closed";
  merged?: boolean;
  body?: string;
  headRef?: string;
  headSha?: string;
  baseRef?: string;
  baseSha?: string;
  author?: string;
  files?: FakeGitHubCollectionInput<FakeGitHubFileInput>;
  changedFiles?: number;
  confirmationHeadSha?: string;
}

export interface FakeGitHubWorkflowRunInput {
  id: number;
  name?: string;
  headSha?: string;
  status: string;
  conclusion?: string | null;
  url?: string;
}

export interface FakeGitHubWorkflowJobsInput {
  runId: number;
  jobs: FakeGitHubCollectionInput<Record<string, unknown>>;
}

export interface FakeGitHubRulesetInput {
  branch: string;
  rules: FakeGitHubCollectionInput<Record<string, unknown>>;
}

export interface FakeGitHubBranchProtectionInput {
  branch: string;
  requiredStatusChecks?: Record<string, unknown>;
  notFound?: boolean;
}

export interface FakeGitHubCheckRunInput {
  id?: number;
  name: string;
  headSha?: string;
  status: string;
  conclusion?: string | null;
  url?: string;
  appId?: number;
  appSlug?: string;
}

export interface FakeGitHubCommitStatusInput {
  context: string;
  headSha?: string;
  state: string;
  url?: string;
}

export type FakeGitHubIssueComment = FakeGitHubDispatcherIssueComment;

export interface FakeGitHubIssueInput {
  number: number;
  title: string;
  body?: string;
  labels?: string[];
  events?: unknown[];
  comments?: FakeGitHubIssueComment[];
  includeReadyBinding?: boolean;
  injectCommentOnPost?: FakeGitHubIssueComment;
  metadataReadMutation?: FakeGitHubDispatcherMutation;
}

export type FakeGitHubEndpointOverride = FakeGitHubDispatcherEndpointOverride;

export interface FakeGitHubApiOptions {
  repository?: string;
  statePath?: string;
  userLogin?: string;
  legacyIssueNumber?: number;
  endpointOverrides?: FakeGitHubEndpointOverride[];
  pulls?: FakeGitHubPullRequestInput[];
  fallbackPull?: FakeGitHubPullRequestInput;
  workflowRuns?: FakeGitHubWorkflowRunInput[];
  workflowJobs?: FakeGitHubWorkflowJobsInput[];
  rulesets?: FakeGitHubRulesetInput[];
  branchProtection?: FakeGitHubBranchProtectionInput[];
  checkRuns?: FakeGitHubCheckRunInput[];
  commitStatuses?: FakeGitHubCommitStatusInput[];
  issues?: FakeGitHubIssueInput[];
}

export const ISSUE_SPEC_DIGEST_TEST_VECTORS = [
  {
    name: "ascii",
    title: "ASCII fixture issue",
    body: "Plain ASCII body.",
    digest: "6686c6b0402daa05aece68bc2fad832c1e3ef9068410f130849f8bd09717ca26",
  },
  {
    name: "unicode",
    title: "Unicode fixture issue — café ✓",
    body: "Body with Unicode: café, , and ✓.",
    digest: "6071686786a71407f8ea76a9b56538f911eeb58b63e168ecdd3218a3bca6a5cc",
  },
  {
    name: "multiline",
    title: "Multiline fixture issue",
    body: "First line.\n\nSecond line with details.\nThird line.",
    digest: "84cd7052e99abf0dca9e8cf83e1817913c1b8de4ae345e7d241577c52a570e4d",
  },
  {
    name: "empty-body",
    title: "Empty body fixture issue",
    body: "",
    digest: "8f8952120727f6a6fce2111ee429c196cbf0666ea7cf14dd106c7c004ff33a72",
  },
] as const;

export type FakeReadyBindingState =
  "valid" | "missing" | "malformed" | "stale" | "mismatch" | "unproven";

export function fakeReadyBindingComments(options: {
  state: FakeReadyBindingState;
  issueNumber: number;
  title: string;
  body?: string;
  actorLogin: string;
  readyEventCreatedAt: string;
  recordedAt?: string;
}): FakeGitHubIssueComment[] {
  if (options.state === "missing") return [];
  const recordedAt = options.recordedAt ?? "2026-01-01T00:00:01Z";
  const eventCreatedAt =
    options.state === "stale" ? "2025-12-31T00:00:00Z" : options.readyEventCreatedAt;
  const digestBody = options.state === "mismatch" ? `${options.body ?? ""}\nmutated` : options.body;
  const record = makeIssueReadyBindingRecord({
    issueNumber: options.issueNumber,
    title: options.title,
    body: digestBody,
    readyEventCreatedAt: eventCreatedAt,
    actorLogin: options.actorLogin,
    recordedAt,
  });
  const body =
    options.state === "malformed"
      ? `<!-- ${ISSUE_READY_BINDING_MARKER}\nnot valid json\n-->\n\nMalformed fixture binding.\n`
      : renderIssueReadyBindingComment(record);
  return [
    {
      id: 1,
      body,
      created_at: recordedAt,
      ...(options.state === "unproven" ? {} : { user: { login: options.actorLogin } }),
    },
  ];
}

export function fakeRequiredStatusChecksRule(
  checks: Array<{ context: string; integrationId?: number }>,
): Record<string, unknown> {
  return {
    type: "required_status_checks",
    parameters: {
      required_status_checks: checks.map((check) => ({
        context: check.context,
        ...(check.integrationId === undefined ? {} : { integration_id: check.integrationId }),
      })),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectionItems<T>(collection: FakeGitHubCollectionInput<T>): T[] {
  return Array.isArray(collection) ? collection : collection.items;
}

function mapCollection<T, U>(
  collection: FakeGitHubCollectionInput<T>,
  map: (item: T) => U,
): FakeGitHubCollectionInput<U> {
  if (Array.isArray(collection)) return collection.map(map);
  return { ...collection, items: collection.items.map(map) };
}

function normalizeFile(file: FakeGitHubFileInput): Record<string, unknown> {
  if (typeof file === "string") return { filename: file };
  return {
    filename: file.filename ?? file.path ?? "unknown",
    ...(file.previousFilename || file.previous_filename
      ? { previous_filename: file.previousFilename ?? file.previous_filename }
      : {}),
    ...(file.status ? { status: file.status } : {}),
  };
}

function normalizePull(input: FakeGitHubPullRequestInput): FakeGitHubDispatcherPull {
  const files = mapCollection(input.files ?? [], normalizeFile);
  return {
    number: input.number,
    title: input.title ?? "fake pull request",
    state: input.state ?? "open",
    merged: input.merged === true,
    body: input.body ?? "",
    headRef: input.headRef ?? "dependabot/npm/x",
    headSha: input.headSha ?? FAKE_GITHUB_HEAD_SHA,
    baseRef: input.baseRef ?? "main",
    baseSha: input.baseSha ?? FAKE_GITHUB_HEAD_SHA,
    author: input.author ?? "app/dependabot",
    files,
    changedFiles: input.changedFiles ?? collectionItems(files).length,
    ...(input.confirmationHeadSha ? { confirmationHeadSha: input.confirmationHeadSha } : {}),
  };
}

function normalizeWorkflowRun(input: FakeGitHubWorkflowRunInput): FakeGitHubDispatcherWorkflowRun {
  return {
    id: input.id,
    name: input.name ?? "CI",
    head_sha: input.headSha ?? FAKE_GITHUB_HEAD_SHA,
    status: input.status,
    conclusion: input.conclusion ?? null,
    ...(input.url ? { html_url: input.url } : {}),
  };
}

function normalizeCheckRun(
  input: FakeGitHubCheckRunInput,
  index: number,
): FakeGitHubDispatcherCheckRun {
  return {
    id: input.id ?? 900 + index,
    name: input.name,
    head_sha: input.headSha ?? FAKE_GITHUB_HEAD_SHA,
    status: input.status,
    conclusion: input.conclusion ?? null,
    ...(input.url ? { html_url: input.url } : {}),
    ...(input.appId !== undefined || input.appSlug !== undefined
      ? { app: { id: input.appId ?? null, slug: input.appSlug ?? null } }
      : {}),
  };
}

function normalizeCommitStatus(
  input: FakeGitHubCommitStatusInput,
): FakeGitHubDispatcherCommitStatus {
  return {
    context: input.context,
    head_sha: input.headSha ?? FAKE_GITHUB_HEAD_SHA,
    state: input.state,
    target_url: input.url ?? null,
  };
}

function readyEventCreatedAt(events: unknown[]): string {
  for (const event of [...events].reverse()) {
    if (!isRecord(event) || event.event !== "labeled" || !isRecord(event.label)) continue;
    if (event.label.name === "factory:ready" && typeof event.created_at === "string") {
      return event.created_at;
    }
  }
  return "2026-01-01T00:00:00Z";
}

function normalizeIssue(input: FakeGitHubIssueInput, userLogin: string): FakeGitHubDispatcherIssue {
  const comments = [...(input.comments ?? [])];
  const includeReadyBinding = input.includeReadyBinding === true;
  if (
    includeReadyBinding &&
    !comments.some((comment) => comment.body.includes(ISSUE_READY_BINDING_MARKER))
  ) {
    const createdAt = readyEventCreatedAt(input.events ?? []);
    const nextId = Math.max(0, ...comments.map((comment) => comment.id)) + 1;
    const [binding] = fakeReadyBindingComments({
      state: "valid",
      issueNumber: input.number,
      title: input.title,
      body: input.body ?? "",
      actorLogin: userLogin,
      readyEventCreatedAt: createdAt,
    });
    if (binding) comments.push({ ...binding, id: nextId });
  }
  return {
    number: input.number,
    title: input.title,
    body: input.body ?? "",
    labels: input.labels ?? ["factory:ready"],
    events: input.events ?? [],
    comments,
    nextCommentId: Math.max(0, ...comments.map((comment) => comment.id)) + 1,
    ...(input.injectCommentOnPost ? { injectCommentOnPost: input.injectCommentOnPost } : {}),
    ...(input.metadataReadMutation ? { metadataReadMutation: input.metadataReadMutation } : {}),
  };
}

function normalizeState(options: FakeGitHubApiOptions): FakeGitHubDispatcherState {
  const userLogin = options.userLogin ?? "human-operator";
  const issues: Record<string, FakeGitHubDispatcherIssue> = {};
  let legacyIssue: (FakeGitHubDispatcherIssue & { legacyIssueNumber: number }) | undefined;
  for (const issue of options.issues ?? []) {
    const normalized = normalizeIssue(issue, userLogin);
    if (issue.number === options.legacyIssueNumber) {
      legacyIssue = { ...normalized, legacyIssueNumber: issue.number };
    } else {
      issues[String(issue.number)] = normalized;
    }
  }
  const pulls: Record<string, FakeGitHubDispatcherPull> = {};
  for (const pull of options.pulls ?? []) pulls[String(pull.number)] = normalizePull(pull);
  const fallbackPull = options.fallbackPull ? normalizePull(options.fallbackPull) : undefined;
  const workflowJobs: Record<
    string,
    FakeGitHubDispatcherCollectionInput<Record<string, unknown>>
  > = {};
  for (const entry of options.workflowJobs ?? []) workflowJobs[String(entry.runId)] = entry.jobs;
  const rulesets: Record<string, FakeGitHubDispatcherCollectionInput<Record<string, unknown>>> = {};
  for (const entry of options.rulesets ?? []) rulesets[entry.branch] = entry.rules;
  const branchProtection: Record<string, FakeGitHubDispatcherBranchProtection> = {};
  for (const entry of options.branchProtection ?? []) {
    branchProtection[entry.branch] = {
      notFound: entry.notFound === true,
      requiredStatusChecks: entry.requiredStatusChecks ?? {},
    };
  }
  return {
    userLogin,
    issues,
    pulls,
    fallbackPull,
    workflowRuns: (options.workflowRuns ?? []).map(normalizeWorkflowRun),
    workflowJobs,
    rulesets,
    branchProtection,
    checkRuns: (options.checkRuns ?? []).map(normalizeCheckRun),
    commitStatuses: (options.commitStatuses ?? []).map(normalizeCommitStatus),
    ...(legacyIssue ?? {}),
  };
}

const dispatcherSourcePath = fileURLToPath(
  new URL("./fake-github-api-dispatcher.ts", import.meta.url),
);
let cachedDispatcherRuntimeSource: string | undefined;

function fakeGitHubApiDispatcherRuntimeSource(): string {
  if (cachedDispatcherRuntimeSource !== undefined) return cachedDispatcherRuntimeSource;
  const source = readFileSync(dispatcherSourcePath, "utf8");
  const transpiled = transpileModule(source, {
    fileName: dispatcherSourcePath,
    reportDiagnostics: true,
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const errors = (transpiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    throw new Error(
      `fake GitHub API dispatcher must transpile cleanly: ${errors
        .map((diagnostic) => flattenDiagnosticMessageText(diagnostic.messageText, " "))
        .join("; ")}`,
    );
  }
  cachedDispatcherRuntimeSource = transpiled.outputText;
  return cachedDispatcherRuntimeSource;
}

export function fakeGitHubApi(options: FakeGitHubApiOptions = {}): string {
  const repository = options.repository ?? "example/repo";
  const statePath = options.statePath ?? ".fake-github-api-state.json";
  const initialState = normalizeState(options);
  const dispatcherConfig: FakeGitHubDispatcherConfig = {
    repository,
    statePath,
    initialState,
    endpointOverrides: options.endpointOverrides ?? [],
    headShaToken: FAKE_GITHUB_HEAD_SHA,
  };
  return `${fakeGitHubApiDispatcherRuntimeSource()}
fakeGitHubApiDispatcher(${JSON.stringify(dispatcherConfig, null, 2)});
`;
}
