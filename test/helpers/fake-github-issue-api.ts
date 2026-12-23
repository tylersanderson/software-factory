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
  injectCommentOnPost?: FakeIssueComment;
  userLogin?: string;
}): string {
  const issueNumber = options.issueNumber ?? 42;
  const initialState = {
    title: options.issueTitle ?? "fixture issue",
    body: options.issueBody ?? "",
    labels: options.issueLabels ?? ["factory:ready"],
    comments: options.issueComments ?? [],
    nextCommentId:
      Math.max(0, ...(options.issueComments ?? []).map((comment) => comment.id)) + 1 || 1,
  };
  const issueEvents = options.issueEvents ?? [
    {
      event: "labeled",
      label: { name: "factory:ready" },
      actor: { login: options.userLogin ?? "human-operator" },
      created_at: "2026-01-01T00:00:00Z",
    },
  ];
  return `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const statePath = path.join(process.cwd(), ".fake-github-issue-state.json");
let state = ${JSON.stringify(initialState)};
if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, "utf8"));
function saveState() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\\n");
}
if (endpoint === "user") {
  console.log(JSON.stringify({ login: ${JSON.stringify(options.userLogin ?? "human-operator")} }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/${issueNumber}") {
  console.log(JSON.stringify({
    title: state.title,
    body: state.body,
    updated_at: "2026-01-01T00:00:00Z",
    labels: state.labels.map((name) => ({ name })),
  }));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/${issueNumber}\\/events\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify(${JSON.stringify(issueEvents)}));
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
  if (!state.labels.includes(label)) state.labels.push(label);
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
