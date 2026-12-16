import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import path from "node:path";
import { expect } from "vitest";

export const cliPath = path.resolve(process.cwd(), "dist/cli.js");

export type CliResult = SpawnSyncReturns<string>;

export function runCli(args: string[], cwd: string, input?: string): CliResult {
  return spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: "utf8", input });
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

export function parseCliJson<T>(result: CliResult): T {
  expectCliSuccess(result);
  return JSON.parse(result.stdout) as T;
}
