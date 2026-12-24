import {
  ISSUE_READY_BINDING_MARKER,
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";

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

export interface FakeGitHubIssueComment {
  id: number;
  body: string;
  created_at: string;
  user?: { login: string };
}

export interface FakeGitHubIssueInput {
  number: number;
  title: string;
  body?: string;
  labels?: string[];
  events?: unknown[];
  comments?: FakeGitHubIssueComment[];
  includeReadyBinding?: boolean;
  injectCommentOnPost?: FakeGitHubIssueComment;
  metadataReadMutation?: { read: number; title?: string; body?: string };
}

export interface FakeGitHubEndpointOverride {
  endpoint: string;
  method?: string;
  response?: unknown;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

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

function normalizePull(input: FakeGitHubPullRequestInput): Record<string, unknown> {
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

function normalizeWorkflowRun(input: FakeGitHubWorkflowRunInput): Record<string, unknown> {
  return {
    id: input.id,
    name: input.name ?? "CI",
    head_sha: input.headSha ?? FAKE_GITHUB_HEAD_SHA,
    status: input.status,
    conclusion: input.conclusion ?? null,
    ...(input.url ? { html_url: input.url } : {}),
  };
}

function normalizeCheckRun(input: FakeGitHubCheckRunInput, index: number): Record<string, unknown> {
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

function normalizeCommitStatus(input: FakeGitHubCommitStatusInput): Record<string, unknown> {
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

function normalizeIssue(input: FakeGitHubIssueInput, userLogin: string): Record<string, unknown> {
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

function normalizeState(options: FakeGitHubApiOptions): Record<string, unknown> {
  const userLogin = options.userLogin ?? "human-operator";
  const issues: Record<string, unknown> = {};
  let legacyIssue: Record<string, unknown> = {};
  for (const issue of options.issues ?? []) {
    const normalized = normalizeIssue(issue, userLogin);
    if (issue.number === options.legacyIssueNumber) {
      legacyIssue = { ...normalized, legacyIssueNumber: issue.number };
    } else {
      issues[String(issue.number)] = normalized;
    }
  }
  const pulls: Record<string, unknown> = {};
  for (const pull of options.pulls ?? []) pulls[String(pull.number)] = normalizePull(pull);
  const fallbackPull = options.fallbackPull ? normalizePull(options.fallbackPull) : undefined;
  const workflowJobs: Record<string, unknown> = {};
  for (const entry of options.workflowJobs ?? []) workflowJobs[String(entry.runId)] = entry.jobs;
  const rulesets: Record<string, unknown> = {};
  for (const entry of options.rulesets ?? []) rulesets[entry.branch] = entry.rules;
  const branchProtection: Record<string, unknown> = {};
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
    ...legacyIssue,
  };
}

export function fakeGitHubApi(options: FakeGitHubApiOptions = {}): string {
  const repository = options.repository ?? "example/repo";
  const statePath = options.statePath ?? ".fake-github-api-state.json";
  const initialState = normalizeState(options);
  return `const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const repository = ${JSON.stringify(repository)};
const statePath = path.join(process.cwd(), ${JSON.stringify(statePath)});
const initialState = ${JSON.stringify(initialState)};
const endpointOverrides = ${JSON.stringify(options.endpointOverrides ?? [])};
let state = initialState;
if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
function saveState() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\\n");
}
const ghApiValueFlags = new Set([
  "-f",
  "--field",
  "-F",
  "--raw-field",
  "--input",
  "-H",
  "--header",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--hostname",
  "--cache",
  "--preview",
]);
const ghApiImplicitPostFlags = new Set(["-f", "--field", "-F", "--raw-field", "--input"]);
function parseMethod() {
  let parsed = "GET";
  let explicitMethod = false;
  let implicitPost = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--method" || token === "-X") {
      parsed = String(args[index + 1] || parsed).toUpperCase();
      explicitMethod = true;
      index += 1;
      continue;
    }
    if (token.startsWith("--method=")) {
      parsed = token.slice("--method=".length).toUpperCase();
      explicitMethod = true;
      continue;
    }
    if (token.startsWith("-X") && token.length > 2) {
      parsed = token.slice(2).toUpperCase();
      explicitMethod = true;
      continue;
    }
    if (ghApiValueFlags.has(token)) {
      if (ghApiImplicitPostFlags.has(token)) implicitPost = true;
      index += 1;
      continue;
    }
    if (token.startsWith("--field=") || token.startsWith("--raw-field=") || token.startsWith("--input=")) {
      implicitPost = true;
      continue;
    }
    if ((token.startsWith("-f") || token.startsWith("-F")) && token.length > 2) implicitPost = true;
  }
  return explicitMethod || !implicitPost ? parsed : "POST";
}
const method = parseMethod();
function failUnexpected() {
  console.error("unexpected gh api invocation: " + method + " " + endpoint);
  process.exit(1);
}
function requireGet() {
  if (method !== "GET") failUnexpected();
}
function resolveOutput(value, key) {
  if (value === ${JSON.stringify(FAKE_GITHUB_HEAD_SHA)} && /(^|_)sha$/i.test(key || "")) return oid;
  if (Array.isArray(value)) return value.map((item) => resolveOutput(item, key));
  if (value && typeof value === "object") {
    const resolved = {};
    for (const childKey of Object.keys(value)) resolved[childKey] = resolveOutput(value[childKey], childKey);
    return resolved;
  }
  return value;
}
function writeJson(value) {
  console.log(JSON.stringify(resolveOutput(value)));
}
function resolveSha(value) {
  return value === ${JSON.stringify(FAKE_GITHUB_HEAD_SHA)} || value === undefined || value === null ? oid : value;
}
function splitEndpoint() {
  const index = endpoint.indexOf("?");
  return {
    path: index < 0 ? endpoint : endpoint.slice(0, index),
    query: index < 0 ? "" : endpoint.slice(index + 1),
  };
}
const endpointParts = splitEndpoint();
function positivePage(raw) {
  if (!/^page=[1-9][0-9]*$/.test(raw || "")) failUnexpected();
  return Number(raw.slice("page=".length));
}
function paginatedQuery() {
  const pairs = endpointParts.query.split("&");
  if (pairs.length !== 2 || pairs[0] !== "per_page=100") failUnexpected();
  return positivePage(pairs[1]);
}
function paginatedQueryWithFirst(name) {
  const pairs = endpointParts.query.split("&");
  if (pairs.length !== 3 || pairs[1] !== "per_page=100") failUnexpected();
  const prefix = name + "=";
  if (!pairs[0].startsWith(prefix) || pairs[0].length === prefix.length) failUnexpected();
  return { value: pairs[0].slice(prefix.length), page: positivePage(pairs[2]) };
}
function collectionData(collection) {
  if (Array.isArray(collection)) return { items: collection };
  if (collection && Array.isArray(collection.items)) return collection;
  return { items: [] };
}
function paginate(collection, page) {
  const data = collectionData(collection);
  if (data.alwaysFullPages === true && data.items.length > 0) {
    const result = [];
    while (result.length < 100) result.push(data.items[result.length % data.items.length]);
    return result;
  }
  return data.items.slice((page - 1) * 100, page * 100);
}
function collectionTotal(collection, itemsOnEndpoint) {
  const data = collectionData(collection);
  return typeof data.totalCount === "number" ? data.totalCount : itemsOnEndpoint.length;
}
function repositoryRelativePath() {
  const prefix = "repos/" + repository + "/";
  if (!endpointParts.path.startsWith(prefix)) failUnexpected();
  return endpointParts.path.slice(prefix.length);
}
function lookupBranch(map, encodedBranch) {
  for (const branch of Object.keys(map || {})) {
    if (encodeURIComponent(branch) === encodedBranch) return map[branch];
  }
  return undefined;
}
function lookupIssue(number) {
  if (state.legacyIssueNumber === number) return state;
  return (state.issues || {})[String(number)];
}
function lookupPull(number) {
  return (state.pulls || {})[String(number)] || state.fallbackPull;
}
function trackedRead(subject, key, persist) {
  subject.readCounts = subject.readCounts || {};
  subject.readCounts[key] = Number(subject.readCounts[key] || 0) + 1;
  if (persist) saveState();
  return subject.readCounts[key];
}
function fieldValue(prefix) {
  const found = args.find((value) => value.startsWith(prefix));
  return found === undefined ? undefined : found.slice(prefix.length);
}
for (const override of endpointOverrides) {
  const overrideMethod = String(override.method || "GET").toUpperCase();
  if (override.endpoint !== endpoint || overrideMethod !== method) continue;
  if (override.stderr) process.stderr.write(String(override.stderr) + (String(override.stderr).endsWith("\\n") ? "" : "\\n"));
  if (override.response !== undefined) {
    console.log(JSON.stringify(resolveOutput(override.response)));
  } else if (override.stdout !== undefined) {
    process.stdout.write(String(override.stdout) + (String(override.stdout).endsWith("\\n") ? "" : "\\n"));
  }
  process.exit(Number(override.exitCode || 0));
}
if (endpoint === "user") {
  requireGet();
  writeJson({ login: state.userLogin || "human-operator" });
  process.exit(0);
}
const relative = repositoryRelativePath();
const segments = relative.split("/");
if (segments[0] === "pulls" && segments.length === 2 && /^[0-9]+$/.test(segments[1])) {
  requireGet();
  const pull = lookupPull(segments[1]);
  if (!pull) failUnexpected();
  const reads = trackedRead(pull, "metadata", Boolean(pull.confirmationHeadSha));
  const headSha = reads > 1 && pull.confirmationHeadSha ? pull.confirmationHeadSha : resolveSha(pull.headSha);
  writeJson({
    title: pull.title,
    state: pull.state,
    merged: pull.merged,
    merged_at: pull.merged ? "2026-01-02T00:00:00Z" : null,
    body: pull.body,
    head: { ref: pull.headRef, sha: headSha },
    base: { ref: pull.baseRef, sha: resolveSha(pull.baseSha) },
    changed_files: pull.changedFiles,
    user: { login: pull.author },
  });
  process.exit(0);
}
if (
  segments[0] === "pulls" &&
  segments.length === 3 &&
  /^[0-9]+$/.test(segments[1]) &&
  segments[2] === "files"
) {
  requireGet();
  const pull = lookupPull(segments[1]);
  if (!pull) failUnexpected();
  writeJson(paginate(pull.files, paginatedQuery()));
  process.exit(0);
}
if (segments[0] === "actions" && segments[1] === "runs" && segments.length === 2) {
  requireGet();
  const query = paginatedQueryWithFirst("head_sha");
  const matching = (state.workflowRuns || []).filter((run) => resolveSha(run.head_sha) === query.value);
  writeJson({
    total_count: matching.length,
    workflow_runs: paginate(matching, query.page),
  });
  process.exit(0);
}
if (
  segments[0] === "actions" &&
  segments[1] === "runs" &&
  segments.length === 4 &&
  /^[0-9]+$/.test(segments[2]) &&
  segments[3] === "jobs"
) {
  requireGet();
  const jobs = (state.workflowJobs || {})[segments[2]];
  if (!jobs) failUnexpected();
  const pageJobs = paginate(jobs, paginatedQuery());
  writeJson({ total_count: collectionTotal(jobs, collectionData(jobs).items), jobs: pageJobs });
  process.exit(0);
}
if (segments[0] === "rules" && segments[1] === "branches" && segments.length === 3) {
  requireGet();
  const rules = lookupBranch(state.rulesets || {}, segments[2]);
  if (!rules) failUnexpected();
  writeJson(paginate(rules, paginatedQuery()));
  process.exit(0);
}
if (
  segments[0] === "branches" &&
  segments.length === 4 &&
  segments[2] === "protection" &&
  segments[3] === "required_status_checks"
) {
  requireGet();
  const protection = lookupBranch(state.branchProtection || {}, segments[1]);
  if (!protection) failUnexpected();
  if (protection.notFound) {
    console.log(JSON.stringify({ message: "Branch not protected", status: "404" }));
    console.error("gh: Branch not protected (HTTP 404)");
    process.exit(1);
  }
  writeJson(protection.requiredStatusChecks || {});
  process.exit(0);
}
if (segments[0] === "commits" && segments.length === 3 && segments[2] === "check-runs") {
  requireGet();
  const matching = (state.checkRuns || []).filter((run) => resolveSha(run.head_sha) === segments[1]);
  writeJson({ total_count: matching.length, check_runs: paginate(matching, paginatedQuery()) });
  process.exit(0);
}
if (segments[0] === "commits" && segments.length === 3 && segments[2] === "statuses") {
  requireGet();
  const matching = (state.commitStatuses || []).filter((status) => resolveSha(status.head_sha) === segments[1]);
  writeJson(paginate(matching, paginatedQuery()));
  process.exit(0);
}
if (segments[0] === "issues" && segments.length >= 2 && /^[0-9]+$/.test(segments[1])) {
  const issueNumber = Number(segments[1]);
  const issue = lookupIssue(issueNumber);
  if (!issue) failUnexpected();
  if (segments.length === 2) {
    requireGet();
    const mutation = issue.metadataReadMutation || null;
    const reads = trackedRead(issue, "metadata", Boolean(mutation));
    const mutate = mutation && reads >= mutation.read;
    writeJson({
      title: mutate && mutation.title !== undefined ? mutation.title : issue.title,
      body: mutate && mutation.body !== undefined ? mutation.body : issue.body,
      updated_at: "2026-01-01T00:00:00Z",
      labels: (issue.labels || []).map((name) => ({ name })),
    });
    process.exit(0);
  }
  if (segments.length === 3 && segments[2] === "events") {
    requireGet();
    writeJson(paginate(issue.events || [], paginatedQuery()));
    process.exit(0);
  }
  if (segments.length === 3 && segments[2] === "comments" && endpointParts.query) {
    requireGet();
    writeJson(paginate(issue.comments || [], paginatedQuery()));
    process.exit(0);
  }
  if (segments.length === 3 && segments[2] === "comments" && method === "POST") {
    const injected = issue.injectCommentOnPost || null;
    issue.comments = issue.comments || [];
    if (injected && !issue.comments.some((comment) => comment.id === injected.id)) {
      issue.comments.push(injected);
      issue.nextCommentId = Math.max(Number(issue.nextCommentId || 1), injected.id + 1);
    }
    const body = fieldValue("body=");
    if (body === undefined) {
      console.error("missing comment body field for POST " + endpointParts.path);
      process.exit(1);
    }
    const created = {
      id: Number(issue.nextCommentId || 1),
      body,
      created_at: new Date(Date.parse("2026-01-02T00:00:00Z") + issue.comments.length * 1000).toISOString(),
      user: { login: state.userLogin || "human-operator" },
    };
    issue.nextCommentId = created.id + 1;
    issue.comments.push(created);
    saveState();
    writeJson(created);
    process.exit(0);
  }
  if (segments.length === 3 && segments[2] === "labels" && method === "POST") {
    const label = fieldValue("labels[]=");
    if (label === undefined) {
      console.error("missing label field for POST " + endpointParts.path);
      process.exit(1);
    }
    issue.labels = issue.labels || [];
    if (!issue.labels.includes(label)) {
      issue.labels.push(label);
      if (label === "factory:ready") {
        issue.events = issue.events || [];
        issue.events.push({
          event: "labeled",
          label: { name: "factory:ready" },
          actor: { login: state.userLogin || "human-operator" },
          created_at: "2026-01-02T00:00:00Z",
        });
      }
    }
    saveState();
    writeJson([]);
    process.exit(0);
  }
  if (segments.length === 4 && segments[2] === "labels" && method === "DELETE") {
    const label = decodeURIComponent(segments[3]);
    issue.labels = (issue.labels || []).filter((candidate) => candidate !== label);
    saveState();
    writeJson([]);
    process.exit(0);
  }
}
failUnexpected();
`;
}
