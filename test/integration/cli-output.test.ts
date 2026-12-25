import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { cliPath, expectCliSuccess, runCli } from "../helpers/cli.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

interface ClosedStdoutResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

function runCliWithClosedStdout(args: string[], cwd: string): Promise<ClosedStdoutResult> {
  const launcher = [
    `process.argv = [process.argv[0], ${JSON.stringify(cliPath)}, ...${JSON.stringify(args)}];`,
    `setTimeout(() => import(${JSON.stringify(pathToFileURL(cliPath).href)}), 50);`,
  ].join("\n");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", launcher], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdout.destroy();
    child.on("error", reject);
    child.on("close", (status, signal) => {
      resolve({ status, signal, stderr });
    });
  });
}

describe("CLI output stream failures", () => {
  test.each([
    ["context --json", ["context", "--json"]],
    ["skill printing", ["skill", "factory-run"]],
  ])("%s exits successfully without an unhandled EPIPE trace", async (_name, args) => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const result = await runCliWithClosedStdout(args, repo);

    expect(result.status).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.stderr).toBe("");
  });

  test("EPIPE preserves the command's nonzero result instead of replacing it", async () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    rmSync(path.join(repo, ".factory", "context.md"), { force: true });

    const result = await runCliWithClosedStdout(["sync", "--check"], repo);

    expect(result.status).toBe(1);
    expect(result.signal).toBeNull();
    expect(result.stderr).toBe("");
  });

  test("normal output bytes remain unchanged for deterministic commands", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const first = runCli(["port", "issue", "93"], repo);
    const second = runCli(["port", "issue", "93"], repo);

    expectCliSuccess(first);
    expectCliSuccess(second);
    expect(first.stdout).toBe(`${3101 + (93 % 90)}\n`);
    expect(second.stdout).toBe(first.stdout);
  });
});
