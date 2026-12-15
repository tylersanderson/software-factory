import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dirs: string[] = [];

export function makeTempDir(prefix = "software-factory-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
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

export function installFakeGh(repo: string, handler: string): () => void {
  const bin = makeTempDir("software-factory-fake-bin-");
  const script = path.join(bin, "gh");
  writeFileSync(script, `#!/usr/bin/env bash\n${handler}\n`);
  chmodSync(script, 0o755);
  if (process.platform === "win32") {
    writeFileSync(path.join(bin, "gh.cmd"), `@echo off\nbash "%~dp0gh" %*\n`);
  }
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ""}`;
  return () => {
    process.env.PATH = oldPath;
  };
}
