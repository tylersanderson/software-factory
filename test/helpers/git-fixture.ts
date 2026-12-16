import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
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

const dirs: string[] = [];

export function makeTempDir(prefix = "software-factory-test-"): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

export function createGitRepo(name = "repo"): string {
  const parent = makeTempDir();
  const repo = path.join(parent, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "factory@example.com"]);
  git(repo, ["config", "user.name", "Factory Test"]);
  git(repo, ["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(repo, "README.md"), "# fixture\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "initial"]);
  return repo;
}

export function writeFactoryConfig(repo: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(path.join(repo, ".factory"), { recursive: true });
  writeFileSync(
    path.join(repo, ".factory", "config.json"),
    `${JSON.stringify({ schemaVersion: 2, baseBranch: "main", verifyCommand: "npm run verify", ...extra }, null, 2)}\n`,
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

export function installFakeGh(repo: string, handlers: Record<string, string>): FakeGhRestore {
  const bin = makeTempDir("software-factory-fake-bin-");
  const executable = path.join(bin, process.platform === "win32" ? "gh.exe" : "gh");
  if (process.platform === "win32") {
    try {
      linkSync(process.execPath, executable);
    } catch {
      copyFileSync(process.execPath, executable);
    }
  } else {
    symlinkSync(process.execPath, executable);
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

  const logPath = path.join(makeTempDir("software-factory-gh-log-"), "invocations.jsonl");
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
