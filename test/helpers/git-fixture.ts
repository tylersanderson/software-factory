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
import { fakeGitHubApi } from "./fake-github-api.js";
import { fakeGhPrHandlerMetadata } from "./fake-gh-scripts.js";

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
  method: string;
  mutation: boolean;
}

export interface FakeGhRestore {
  (): void;
  logPath: string;
  invocations(): FakeGhInvocation[];
}

const GH_API_VALUE_FLAGS = new Set([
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
const GH_API_IMPLICIT_POST_FLAGS = new Set(["-f", "--field", "-F", "--raw-field", "--input"]);

function fakeGhApiMethod(argv: string[]): string {
  let method = "GET";
  let explicitMethod = false;
  let implicitPost = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--method" || token === "-X") {
      method = (argv[index + 1] ?? method).toUpperCase();
      explicitMethod = true;
      index += 1;
      continue;
    }
    if (token.startsWith("--method=")) {
      method = token.slice("--method=".length).toUpperCase();
      explicitMethod = true;
      continue;
    }
    if (token.startsWith("-X") && token.length > 2) {
      method = token.slice(2).toUpperCase();
      explicitMethod = true;
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(token)) {
      if (GH_API_IMPLICIT_POST_FLAGS.has(token)) implicitPost = true;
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
    if ((token.startsWith("-f") || token.startsWith("-F")) && token.length > 2) {
      implicitPost = true;
    }
  }
  return explicitMethod || !implicitPost ? method : "POST";
}

function readFakeGhInvocations(logPath: string): FakeGhInvocation[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const parsed = JSON.parse(line) as Omit<FakeGhInvocation, "method" | "mutation"> &
        Partial<Pick<FakeGhInvocation, "method" | "mutation">>;
      const method = parsed.method ?? fakeGhApiMethod(parsed.argv);
      return {
        ...parsed,
        method,
        mutation: parsed.mutation ?? method !== "GET",
      };
    });
}

function apiHandlerDerivedFromPrHandler(source: string): string {
  const metadata = fakeGhPrHandlerMetadata(source);
  if (!metadata) {
    throw new Error(
      "fake gh pr handler metadata is unavailable; declare an explicit shared fakeGitHubApi handler",
    );
  }
  return fakeGitHubApi({
    fallbackPull: {
      number: 0,
      title: "fake pull request",
      headRef: metadata.branch,
      author: metadata.author,
      files: metadata.files,
      changedFiles: metadata.changedFiles,
    },
  });
}

/**
 * Installs fake `gh` endpoints and COMMITS them, so `HEAD` moves. Write any head-bound artifacts
 * (review evidence, approvals bound to head/base commits) only after this call, or use
 * `installReadinessFixture` which installs first and then writes fresh review evidence.
 */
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
