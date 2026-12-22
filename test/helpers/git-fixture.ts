import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FACTORY_CONFIG_SCHEMA_REF } from "../../src/core/config.js";

const dirs: string[] = [];

export function makeTempDir(prefix = "sfactory-test-"): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function removeDirBestEffort(dir: string): boolean {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch {
    return false;
  }
}

let sharedWindowsFakeGhBin: string | undefined;

function windowsFakeGhBin(): string {
  if (!sharedWindowsFakeGhBin) {
    const bin = realpathSync.native(mkdtempSync(path.join(tmpdir(), "sfactory-fake-gh-")));
    copyFileSync(process.execPath, path.join(bin, "gh.exe"));
    sharedWindowsFakeGhBin = bin;
    process.once("exit", () => {
      removeDirBestEffort(bin);
    });
  }
  return sharedWindowsFakeGhBin;
}

export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

export function createGitRepo(name = "repo"): string {
  const parent = makeTempDir();
  const repo = path.join(parent, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main", "--template="]);
  // Keep Git's platform-specific defaults and set the fixture overrides in one write.
  appendFileSync(
    path.join(repo, ".git", "config"),
    "\n[core]\n\tautocrlf = false\n[user]\n\temail = factory@example.com\n\tname = Factory Test\n",
  );
  writeFileSync(path.join(repo, "README.md"), "# fixture\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "initial"]);
  return repo;
}

export function writeFactoryConfig(repo: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(path.join(repo, ".factory"), { recursive: true });
  writeFileSync(
    path.join(repo, ".factory", "config.json"),
    `${JSON.stringify(
      {
        $schema: FACTORY_CONFIG_SCHEMA_REF,
        schemaVersion: 1,
        baseBranch: "main",
        verifyCommand: "npm run verify",
        security: {
          lifecycleMode: "advisory",
          prExecutionMode: "host",
        },
        ...extra,
      },
      null,
      2,
    )}\n`,
  );
}

export interface FakeGhInvocation {
  endpoint: string;
  argv: string[];
  cwd: string;
}

export interface FakeGhRestore {
  (): void;
  logPath: string;
  invocations(): FakeGhInvocation[];
}

function readFakeGhInvocations(logPath: string): FakeGhInvocation[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeGhInvocation);
}

function apiHandlerDerivedFromPrHandler(source: string): string {
  const branch = source.match(/headRefName:\s*"([^"]+)"/)?.[1] ?? "dependabot/npm/x";
  const author = source.match(/author:\s*\{\s*login:\s*"([^"]+)"\s*\}/)?.[1] ?? "app/dependabot";
  const filesRaw = source.match(/files:\s*(\[[\s\S]*?\]),\s*changedFiles/)?.[1] ?? "[]";
  const changedFiles = Number(source.match(/changedFiles:\s*(\d+)/)?.[1] ?? "0");
  let files: unknown[];
  try {
    files = JSON.parse(filesRaw) as unknown[];
  } catch {
    files = [];
  }
  const normalized = files.map((file) => {
    if (typeof file === "string") return { filename: file };
    if (file && typeof file === "object") {
      const record = file as Record<string, unknown>;
      return {
        filename: record.filename ?? record.path,
        ...(record.previousFilename || record.previous_filename
          ? { previous_filename: record.previousFilename ?? record.previous_filename }
          : {}),
        ...(record.status ? { status: record.status } : {}),
      };
    }
    return { filename: "unknown" };
  });
  return `const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (/^repos\\/example\\/repo\\/pulls\\/\\d+$/.test(endpoint)) {
  console.log(JSON.stringify({
    title: "fake pull request",
    head: { ref: ${JSON.stringify(branch)}, sha: oid },
    base: { ref: "main", sha: oid },
    changed_files: ${changedFiles},
    user: { login: ${JSON.stringify(author)} },
  }));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/pulls\\/\\d+\\/files\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify(${JSON.stringify(normalized)}));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/pulls\\/\\d+\\/files\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "user") {
  console.log(JSON.stringify({ login: "human-operator" }));
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
}

export function installFakeGh(repo: string, handlersInput: Record<string, string>): FakeGhRestore {
  const handlers = { ...handlersInput };
  if (handlers.pr && !handlers.api) handlers.api = apiHandlerDerivedFromPrHandler(handlers.pr);
  let bin: string;
  if (process.platform === "win32") {
    bin = windowsFakeGhBin();
  } else {
    bin = makeTempDir("sfactory-fake-bin-");
    symlinkSync(process.execPath, path.join(bin, "gh"));
  }

  if (!git(repo, ["remote"]).trim().split(/\r?\n/).includes("origin")) {
    git(repo, ["remote", "add", "origin", "https://github.com/example/repo.git"]);
  }

  const endpoints = Object.keys(handlers);
  for (const endpoint of endpoints) {
    if (!/^[a-z][a-z0-9-]*$/i.test(endpoint)) {
      throw new Error(`invalid fake gh endpoint: ${endpoint}`);
    }
    const recorder = [
      'const __factoryFakeGhFs = require("node:fs");',
      "if (process.env.FACTORY_FAKE_GH_LOG) {",
      "  __factoryFakeGhFs.appendFileSync(process.env.FACTORY_FAKE_GH_LOG, JSON.stringify({",
      `    endpoint: ${JSON.stringify(endpoint)},`,
      "    argv: process.argv.slice(2),",
      "    cwd: process.cwd(),",
      '  }) + "\\n");',
      "}",
    ].join("\n");
    writeFileSync(path.join(repo, endpoint), `${recorder}\n${handlers[endpoint]!.trim()}\n`);
  }
  git(repo, ["add", "--", ...endpoints]);
  git(repo, ["commit", "-qm", "install fake gh endpoint"]);

  const logPath = path.join(makeTempDir("sfactory-gh-log-"), "invocations.jsonl");
  const oldPath = process.env.PATH;
  const oldLogPath = process.env.FACTORY_FAKE_GH_LOG;
  process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ""}`;
  process.env.FACTORY_FAKE_GH_LOG = logPath;
  const restore = (() => {
    process.env.PATH = oldPath;
    if (oldLogPath === undefined) delete process.env.FACTORY_FAKE_GH_LOG;
    else process.env.FACTORY_FAKE_GH_LOG = oldLogPath;
  }) as FakeGhRestore;
  restore.logPath = logPath;
  restore.invocations = () => readFakeGhInvocations(logPath);
  return restore;
}
