import type { FakeGitHubFileInput } from "./fake-github-api.js";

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

export interface FakeGhPrHandlerMetadata {
  branch: string;
  author: string;
  files: FakeGitHubFileInput[];
  changedFiles: number;
}

const prHandlerMetadata = new Map<string, FakeGhPrHandlerMetadata>();

export function fakeGhPrHandlerMetadata(source: string): FakeGhPrHandlerMetadata | undefined {
  return prHandlerMetadata.get(source);
}

function parseFilesJson(filesJson: string): FakeGitHubFileInput[] {
  try {
    const parsed = JSON.parse(filesJson) as unknown;
    return Array.isArray(parsed) ? (parsed as FakeGitHubFileInput[]) : [];
  } catch {
    return [];
  }
}

export function fakeGhPrHandler(
  branch: string,
  author: string,
  filesJson = "[]",
  changedFiles = 0,
): string {
  const source = `const { execFileSync } = require("node:child_process");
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
  prHandlerMetadata.set(source, {
    branch,
    author,
    files: parseFilesJson(filesJson),
    changedFiles,
  });
  return source;
}
