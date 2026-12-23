export function fakeGhIssueHandler(issueNumber: number, title: string, labels: string[]): string {
  return `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (
  args[0] !== "view" ||
  args[1] !== ${JSON.stringify(String(issueNumber))} ||
  args[2] !== "--json" ||
  args[3] !== "title,labels"
) {
  console.error("unexpected gh issue invocation: " + args.join(" "));
  process.exit(1);
}
let metadata = {
  title: ${JSON.stringify(title)},
  labels: ${JSON.stringify(labels)},
};
const metadataPath = path.join(process.cwd(), ".fake-github-issue-metadata.json");
if (fs.existsSync(metadataPath)) {
  metadata = { ...metadata, ...JSON.parse(fs.readFileSync(metadataPath, "utf8")) };
}
console.log(JSON.stringify({
  title: metadata.title,
  labels: metadata.labels.map((name) => ({ name })),
}));`;
}

export function fakeGhPrHandler(
  branch: string,
  author: string,
  filesJson = "[]",
  changedFiles = 0,
): string {
  return `const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "view") {
  if (
    typeof args[1] !== "string" || !/^[0-9]+$/.test(args[1]) ||
    args[2] !== "--json" ||
    args[3] !== "headRefName,headRefOid,author,files,changedFiles"
  ) {
    console.error("unexpected gh pr view invocation: " + args.join(" "));
    process.exit(1);
  }
  const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  console.log(JSON.stringify({
    headRefName: ${JSON.stringify(branch)},
    headRefOid: oid,
    author: { login: ${JSON.stringify(author)} },
    files: ${filesJson},
    changedFiles: ${changedFiles},
  }));
  process.exit(0);
}
if (args[0] === "checkout") {
  if (typeof args[1] !== "string" || !/^[0-9]+$/.test(args[1]) || !args.includes("--detach")) {
    console.error("unexpected gh pr checkout invocation: " + args.join(" "));
    process.exit(1);
  }
  execFileSync("git", ["checkout", "-q", "--detach", "HEAD"], { stdio: "inherit" });
  process.exit(0);
}
console.error("unexpected gh pr invocation: " + args.join(" "));
process.exit(1);`;
}

export function fakeGhApiHandler(branch: string, author: string, filesJson = "[]"): string {
  return `const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const prMatch = endpoint.match(/^repos\\/example\\/repo\\/pulls\\/(\\d+)$/);
const filesMatch = endpoint.match(/^repos\\/example\\/repo\\/pulls\\/\\d+\\/files\\?per_page=100&page=(\\d+)$/);
if (prMatch) {
  console.log(JSON.stringify({
    title: "fake pull request",
    head: { ref: ${JSON.stringify(branch)}, sha: oid },
    base: { ref: "main", sha: oid },
    user: { login: ${JSON.stringify(author)} },
  }));
  process.exit(0);
}
if (filesMatch) {
  const page = Number(filesMatch[1]);
  const files = (${filesJson}).map((file) => typeof file === "string"
    ? { filename: file }
    : {
        filename: file.filename ?? file.path,
        ...(file.previousFilename || file.previous_filename ? { previous_filename: file.previousFilename ?? file.previous_filename } : {}),
        ...(file.status ? { status: file.status } : {}),
      });
  console.log(JSON.stringify(page === 1 ? files : []));
  process.exit(0);
}
if (endpoint === "user") {
  console.log(JSON.stringify({ login: "human-operator" }));
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
}
