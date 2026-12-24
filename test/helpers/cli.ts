import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "vitest";

export const cliPath = path.resolve(process.cwd(), "dist/cli.js");

export type CliResult = SpawnSyncReturns<string>;

export function runCli(args: string[], cwd: string, input?: string): CliResult {
  return spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: "utf8", input });
}

export function runInteractiveCli(args: string[], cwd: string, input: string): CliResult {
  const script = [
    "process.stdin.isTTY = true;",
    "process.stdout.isTTY = true;",
    `process.argv = [process.argv[0], ${JSON.stringify(cliPath)}, ...${JSON.stringify(args)}];`,
    `await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
  ].join("\n");
  return spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd,
    encoding: "utf8",
    input,
  });
}

export function expectCliSuccess(result: CliResult): void {
  expect(result.error).toBeUndefined();
  expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
  expect(result.stderr).toBe("");
}

export function expectCliFailure(result: CliResult, code?: string): void {
  expect(result.error).toBeUndefined();
  expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(1);
  expect(result.stdout).toBe("");
  if (code) expect(result.stderr).toContain(`[${code}]`);
}

export function expectCliJsonFailure(result: CliResult, code?: string): void {
  expect(result.error).toBeUndefined();
  expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(1);
  expect(result.stdout).toBe("");
  const payload = JSON.parse(result.stderr) as {
    schemaVersion?: number;
    type?: string;
    code?: string;
    message?: string;
    recoveryRequired?: boolean;
  };
  expect(payload.schemaVersion).toBe(1);
  expect(payload.type).toBe("sfactory.error");
  if (code) expect(payload.code).toBe(code);
  expect(typeof payload.message).toBe("string");
  expect(typeof payload.recoveryRequired).toBe("boolean");
}

export function parseCliJson<T>(result: CliResult): T {
  expectCliSuccess(result);
  return JSON.parse(result.stdout) as T;
}
