export interface FakeIssueComment {
  id: number;
  body: string;
  created_at: string;
  user?: { login: string };
}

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
  const issueEvents = options.issueEvents ?? [
    {
      event: "labeled",
      label: { name: "factory:ready" },
      actor: { login: options.userLogin ?? "human-operator" },
      created_at: "2026-01-01T00:00:00Z",
    },
  ];
  const initialState = {
    title: options.issueTitle ?? "fixture issue",
    body: options.issueBody ?? "",
    labels: options.issueLabels ?? ["factory:ready"],
    events: issueEvents,
    comments: options.issueComments ?? [],
    includeReadyBinding: options.includeReadyBinding ?? true,
    nextCommentId:
      Math.max(0, ...(options.issueComments ?? []).map((comment) => comment.id)) + 1 || 1,
  };
  return `const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const statePath = path.join(process.cwd(), ".fake-github-issue-state.json");
let state = ${JSON.stringify(initialState)};
if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, "utf8"));
function digestIssueSpec(title, body) {
  const titleBytes = Buffer.byteLength(title, "utf8");
  const bodyBytes = Buffer.byteLength(body, "utf8");
  return crypto.createHash("sha256")
    .update("sfactory-issue-spec-v1\\n" + titleBytes + "\\n" + title + "\\n" + bodyBytes + "\\n" + body + "\\n", "utf8")
    .digest("hex");
}
function readyBindingBody() {
  const record = {
    schemaVersion: 1,
    kind: "sfactory.issue-ready-binding",
    issue: ${issueNumber},
    digestAlgorithm: "sha256",
    specDigest: digestIssueSpec(state.title, state.body || ""),
    specCanonicalization: "sfactory-issue-spec-v1",
    readyEventCreatedAt: "2026-01-01T00:00:00Z",
    approvedBy: { actorLogin: ${JSON.stringify(options.userLogin ?? "human-operator")} },
    recordedAt: "2026-01-01T00:00:01Z",
  };
  return "<!-- sfactory:issue-ready-binding-v1\\n" + JSON.stringify(record) + "\\n-->\\n\\nSoftware Factory ready specification binding.\\n";
}
if (state.includeReadyBinding !== false && !state.comments.some((comment) => comment.body.includes("sfactory:issue-ready-binding-v1"))) {
  state.comments.push({
    id: state.nextCommentId++,
    body: readyBindingBody(),
    created_at: "2026-01-01T00:00:01Z",
    user: { login: ${JSON.stringify(options.userLogin ?? "human-operator")} },
  });
}
function saveState() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\\n");
}
const metadataReadMutation = ${JSON.stringify(options.metadataReadMutation ?? null)};
let metadataReads = 0;
if (metadataReadMutation && endpoint === "repos/example/repo/issues/${issueNumber}") {
  const countPath = path.join(process.cwd(), ".fake-github-issue-metadata-reads");
  try { metadataReads = Number(fs.readFileSync(countPath, "utf8")) || 0; } catch {}
  metadataReads += 1;
  fs.writeFileSync(countPath, String(metadataReads));
}
if (endpoint === "user") {
  console.log(JSON.stringify({ login: ${JSON.stringify(options.userLogin ?? "human-operator")} }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/${issueNumber}") {
  const mutateMetadata = metadataReadMutation && metadataReads >= metadataReadMutation.read;
  console.log(JSON.stringify({
    title: mutateMetadata && metadataReadMutation.title !== undefined ? metadataReadMutation.title : state.title,
    body: mutateMetadata && metadataReadMutation.body !== undefined ? metadataReadMutation.body : state.body,
    updated_at: "2026-01-01T00:00:00Z",
    labels: state.labels.map((name) => ({ name })),
  }));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/events\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify(state.events));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/events\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/comments\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify(state.comments));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/comments\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/${issueNumber}/comments" && args.includes("POST")) {
  const injected = ${JSON.stringify(options.injectCommentOnPost ?? null)};
  if (injected && !state.comments.some((comment) => comment.id === injected.id)) {
    state.comments.push(injected);
    state.nextCommentId = Math.max(state.nextCommentId, injected.id + 1);
  }
  const fieldIndex = args.findIndex((value) => value.startsWith("body="));
  if (fieldIndex < 0) {
    console.error("missing comment body field: " + args.join(" "));
    process.exit(1);
  }
  const created = {
    id: state.nextCommentId++,
    body: args[fieldIndex].slice("body=".length),
    created_at: new Date(Date.parse("2026-01-02T00:00:00Z") + state.comments.length * 1000).toISOString(),
    user: { login: ${JSON.stringify(options.userLogin ?? "human-operator")} },
  };
  state.comments.push(created);
  saveState();
  console.log(JSON.stringify(created));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/${issueNumber}/labels" && args.includes("POST")) {
  const fieldIndex = args.findIndex((value) => value.startsWith("labels[]="));
  if (fieldIndex < 0) {
    console.error("missing label field: " + args.join(" "));
    process.exit(1);
  }
  const label = args[fieldIndex].slice("labels[]=".length);
  if (!state.labels.includes(label)) {
    state.labels.push(label);
    if (label === "factory:ready") {
      state.events.push({
        event: "labeled",
        label: { name: "factory:ready" },
        actor: { login: ${JSON.stringify(options.userLogin ?? "human-operator")} },
        created_at: "2026-01-02T00:00:00Z",
      });
    }
  }
  saveState();
  console.log("[]");
  process.exit(0);
}
const labelDelete = endpoint.match(/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/labels\\/([^/]+)$/);
if (labelDelete && args.includes("DELETE")) {
  const label = decodeURIComponent(labelDelete[1]);
  state.labels = state.labels.filter((candidate) => candidate !== label);
  saveState();
  console.log("[]");
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
}
