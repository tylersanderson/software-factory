import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeGitHubDispatcherCollection<T = unknown> {
  items: T[];
  alwaysFullPages?: boolean;
  totalCount?: number;
}

export type FakeGitHubDispatcherCollectionInput<T = unknown> =
  T[] | FakeGitHubDispatcherCollection<T>;

export interface FakeGitHubDispatcherEndpointOverride {
  endpoint: string;
  method?: string;
  response?: unknown;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

export interface FakeGitHubDispatcherIssueComment {
  id: number;
  body: string;
  created_at: string;
  user?: { login: string };
}

export interface FakeGitHubDispatcherMutation {
  read: number;
  title?: string;
  body?: string;
}

export interface FakeGitHubDispatcherTrackedSubject {
  readCounts?: Record<string, number>;
}

export interface FakeGitHubDispatcherIssue extends FakeGitHubDispatcherTrackedSubject {
  number?: number;
  title: string;
  body: string;
  labels?: string[];
  events?: unknown[];
  comments?: FakeGitHubDispatcherIssueComment[];
  nextCommentId?: number;
  injectCommentOnPost?: FakeGitHubDispatcherIssueComment;
  metadataReadMutation?: FakeGitHubDispatcherMutation;
}

export interface FakeGitHubDispatcherPull extends FakeGitHubDispatcherTrackedSubject {
  number: number;
  title: string;
  state: string;
  merged: boolean;
  body: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  baseSha: string;
  author: string;
  files: FakeGitHubDispatcherCollectionInput<Record<string, unknown>>;
  changedFiles: number;
  confirmationHeadSha?: string;
}

export interface FakeGitHubDispatcherWorkflowRun {
  id: number;
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
}

export interface FakeGitHubDispatcherBranchProtection {
  notFound: boolean;
  requiredStatusChecks: Record<string, unknown>;
}

export interface FakeGitHubDispatcherCheckRun {
  id: number;
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
  app?: { id: number | null; slug: string | null };
}

export interface FakeGitHubDispatcherCommitStatus {
  context: string;
  head_sha: string;
  state: string;
  target_url: string | null;
}

export interface FakeGitHubDispatcherState {
  number?: number;
  title?: string;
  body?: string;
  labels?: string[];
  events?: unknown[];
  comments?: FakeGitHubDispatcherIssueComment[];
  nextCommentId?: number;
  injectCommentOnPost?: FakeGitHubDispatcherIssueComment;
  metadataReadMutation?: FakeGitHubDispatcherMutation;
  readCounts?: Record<string, number>;
  userLogin?: string;
  issues?: Record<string, FakeGitHubDispatcherIssue>;
  pulls?: Record<string, FakeGitHubDispatcherPull>;
  fallbackPull?: FakeGitHubDispatcherPull;
  workflowRuns?: FakeGitHubDispatcherWorkflowRun[];
  workflowJobs?: Record<string, FakeGitHubDispatcherCollectionInput<Record<string, unknown>>>;
  rulesets?: Record<string, FakeGitHubDispatcherCollectionInput<Record<string, unknown>>>;
  branchProtection?: Record<string, FakeGitHubDispatcherBranchProtection>;
  checkRuns?: FakeGitHubDispatcherCheckRun[];
  commitStatuses?: FakeGitHubDispatcherCommitStatus[];
  legacyIssueNumber?: number;
}

export interface FakeGitHubDispatcherConfig {
  repository: string;
  statePath: string;
  initialState: FakeGitHubDispatcherState;
  endpointOverrides: FakeGitHubDispatcherEndpointOverride[];
  headShaToken: string;
}

export function fakeGitHubApiDispatcher(config: FakeGitHubDispatcherConfig): void {
  const args = process.argv.slice(2);
  const endpoint = args[0] ?? "";
  const repository = config.repository;
  const statePath = join(process.cwd(), config.statePath);
  const initialState = config.initialState;
  const endpointOverrides = config.endpointOverrides;
  let state = initialState;
  if (existsSync(statePath)) {
    state = JSON.parse(readFileSync(statePath, "utf8")) as FakeGitHubDispatcherState;
  }
  const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  function saveState() {
    writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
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
  function parseMethod(): string {
    let parsed = "GET";
    let explicitMethod = false;
    let implicitPost = false;
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index];
      if (token === undefined) continue;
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
      if (
        token.startsWith("--field=") ||
        token.startsWith("--raw-field=") ||
        token.startsWith("--input=")
      ) {
        implicitPost = true;
        continue;
      }
      if ((token.startsWith("-f") || token.startsWith("-F")) && token.length > 2)
        implicitPost = true;
    }
    return explicitMethod || !implicitPost ? parsed : "POST";
  }
  const method = parseMethod();
  function failUnexpected(): never {
    console.error("unexpected gh api invocation: " + method + " " + endpoint);
    process.exit(1);
  }
  function requireGet(): void {
    if (method !== "GET") failUnexpected();
  }
  function resolveOutput(value: unknown, key?: string): unknown {
    if (value === config.headShaToken && /(^|_)sha$/i.test(key || "")) return oid;
    if (Array.isArray(value)) return value.map((item) => resolveOutput(item, key));
    if (value && typeof value === "object") {
      const input = value as Record<string, unknown>;
      const resolved: Record<string, unknown> = {};
      for (const childKey of Object.keys(input)) {
        resolved[childKey] = resolveOutput(input[childKey], childKey);
      }
      return resolved;
    }
    return value;
  }
  function writeJson(value: unknown): void {
    console.log(JSON.stringify(resolveOutput(value)));
  }
  function resolveSha(value: string | undefined | null): string {
    return value === config.headShaToken || value === undefined || value === null ? oid : value;
  }
  function splitEndpoint(): { path: string; query: string } {
    const index = endpoint.indexOf("?");
    return {
      path: index < 0 ? endpoint : endpoint.slice(0, index),
      query: index < 0 ? "" : endpoint.slice(index + 1),
    };
  }
  const endpointParts = splitEndpoint();
  function positivePage(raw: string | undefined): number {
    if (typeof raw !== "string" || !/^page=[1-9][0-9]*$/.test(raw)) failUnexpected();
    return Number(raw.slice("page=".length));
  }
  function paginatedQuery(): number {
    const pairs = endpointParts.query.split("&");
    if (pairs.length !== 2 || pairs[0] !== "per_page=100") failUnexpected();
    return positivePage(pairs[1]);
  }
  function paginatedQueryWithFirst(name: string): { value: string; page: number } {
    const pairs = endpointParts.query.split("&");
    const first = pairs[0];
    if (pairs.length !== 3 || pairs[1] !== "per_page=100") failUnexpected();
    const prefix = name + "=";
    if (typeof first !== "string" || !first.startsWith(prefix) || first.length === prefix.length) {
      failUnexpected();
    }
    return { value: first.slice(prefix.length), page: positivePage(pairs[2]) };
  }
  function collectionData<T>(
    collection: FakeGitHubDispatcherCollectionInput<T> | undefined,
  ): FakeGitHubDispatcherCollection<T> {
    if (Array.isArray(collection)) return { items: collection };
    if (collection && Array.isArray(collection.items)) return collection;
    return { items: [] };
  }
  function paginate<T>(
    collection: FakeGitHubDispatcherCollectionInput<T> | undefined,
    page: number,
  ): T[] {
    const data = collectionData(collection);
    if (data.alwaysFullPages === true && data.items.length > 0) {
      const result: T[] = [];
      while (result.length < 100) result.push(data.items[result.length % data.items.length]!);
      return result;
    }
    return data.items.slice((page - 1) * 100, page * 100);
  }
  function collectionTotal<T>(
    collection: FakeGitHubDispatcherCollectionInput<T> | undefined,
    itemsOnEndpoint: readonly T[],
  ): number {
    const data = collectionData(collection);
    return typeof data.totalCount === "number" ? data.totalCount : itemsOnEndpoint.length;
  }
  function isNumericSegment(value: string | undefined): value is string {
    return typeof value === "string" && /^[0-9]+$/.test(value);
  }

  function repositoryRelativePath(): string {
    const prefix = "repos/" + repository + "/";
    if (!endpointParts.path.startsWith(prefix)) failUnexpected();
    return endpointParts.path.slice(prefix.length);
  }
  function lookupBranch<T>(
    map: Record<string, T> | undefined,
    encodedBranch: string | undefined,
  ): T | undefined {
    const branches = map || {};
    for (const branch of Object.keys(branches)) {
      if (encodeURIComponent(branch) === encodedBranch) return branches[branch];
    }
    return undefined;
  }
  function lookupIssue(number: number): FakeGitHubDispatcherIssue | undefined {
    if (state.legacyIssueNumber === number) return state as FakeGitHubDispatcherIssue;
    return (state.issues || {})[String(number)];
  }
  function lookupPull(number: string): FakeGitHubDispatcherPull | undefined {
    return (state.pulls || {})[String(number)] || state.fallbackPull;
  }
  function trackedRead(
    subject: FakeGitHubDispatcherTrackedSubject,
    key: string,
    persist: boolean,
  ): number {
    subject.readCounts = subject.readCounts || {};
    const next = Number(subject.readCounts[key] || 0) + 1;
    subject.readCounts[key] = next;
    if (persist) saveState();
    return next;
  }
  function fieldValue(prefix: string): string | undefined {
    const found = args.find((value) => value.startsWith(prefix));
    return found === undefined ? undefined : found.slice(prefix.length);
  }
  for (const override of endpointOverrides) {
    const overrideMethod = String(override.method || "GET").toUpperCase();
    if (override.endpoint !== endpoint || overrideMethod !== method) continue;
    if (override.stderr)
      process.stderr.write(
        String(override.stderr) + (String(override.stderr).endsWith("\n") ? "" : "\n"),
      );
    if (override.response !== undefined) {
      console.log(JSON.stringify(resolveOutput(override.response)));
    } else if (override.stdout !== undefined) {
      process.stdout.write(
        String(override.stdout) + (String(override.stdout).endsWith("\n") ? "" : "\n"),
      );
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
  if (segments[0] === "pulls" && segments.length === 1) {
    requireGet();
    const pairs = endpointParts.query.split("&");
    if (pairs.length !== 3 || pairs[0] !== "state=open" || pairs[1] !== "per_page=100") {
      failUnexpected();
    }
    const open = Object.keys(state.pulls || {})
      .map((key) => (state.pulls || {})[key]!)
      .filter((pull) => pull.state === "open");
    writeJson(
      paginate(
        open.map((pull) => ({
          number: pull.number,
          title: pull.title,
          state: pull.state,
          body: pull.body,
          head: { ref: pull.headRef },
        })),
        positivePage(pairs[2]),
      ),
    );
    process.exit(0);
  }
  if (segments[0] === "pulls" && segments.length === 2 && isNumericSegment(segments[1])) {
    requireGet();
    const pull = lookupPull(segments[1]);
    if (!pull) failUnexpected();
    const reads = trackedRead(pull, "metadata", Boolean(pull.confirmationHeadSha));
    const headSha =
      reads > 1 && pull.confirmationHeadSha ? pull.confirmationHeadSha : resolveSha(pull.headSha);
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
    isNumericSegment(segments[1]) &&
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
    const matching = (state.workflowRuns || []).filter(
      (run) => resolveSha(run.head_sha) === query.value,
    );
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
    isNumericSegment(segments[2]) &&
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
    const matching = (state.checkRuns || []).filter(
      (run) => resolveSha(run.head_sha) === segments[1],
    );
    writeJson({ total_count: matching.length, check_runs: paginate(matching, paginatedQuery()) });
    process.exit(0);
  }
  if (segments[0] === "commits" && segments.length === 3 && segments[2] === "statuses") {
    requireGet();
    const matching = (state.commitStatuses || []).filter(
      (status) => resolveSha(status.head_sha) === segments[1],
    );
    writeJson(paginate(matching, paginatedQuery()));
    process.exit(0);
  }
  if (segments[0] === "issues" && segments.length >= 2 && isNumericSegment(segments[1])) {
    const issueNumber = Number(segments[1]);
    const issue = lookupIssue(issueNumber);
    if (!issue) failUnexpected();
    if (segments.length === 2 && method === "PATCH") {
      const body = fieldValue("body=");
      const title = fieldValue("title=");
      if (body === undefined && title === undefined) {
        console.error("missing body/title field for PATCH " + endpointParts.path);
        process.exit(1);
      }
      if (body !== undefined) issue.body = body;
      if (title !== undefined) issue.title = title;
      saveState();
      writeJson({
        title: issue.title,
        body: issue.body,
        updated_at: "2026-01-02T00:00:00Z",
        labels: (issue.labels || []).map((name) => ({ name })),
      });
      process.exit(0);
    }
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
        created_at: new Date(
          Date.parse("2026-01-02T00:00:00Z") + issue.comments.length * 1000,
        ).toISOString(),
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
      const label = decodeURIComponent(segments[3]!);
      issue.labels = (issue.labels || []).filter((candidate) => candidate !== label);
      saveState();
      writeJson([]);
      process.exit(0);
    }
  }
  failUnexpected();
}
