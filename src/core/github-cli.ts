/**
 * Narrow GitHub CLI execution seam.
 *
 * Every `gh` invocation in the package funnels through this module so argument
 * construction, failure handling, and the external-tool dependency live in one
 * auditable place. This is intentionally not a multi-provider abstraction:
 * it is the single GitHub client the factory needs today. A unit test enforces
 * that no other module shells out to gh directly.
 */
import { runCommand, type CommandOptions, type CommandResult } from "./git.js";
import { githubApiArgs, githubRepoArgs } from "./github.js";
import { FactoryError } from "./errors.js";

export function gh(args: string[], cwd: string, options: CommandOptions = {}): CommandResult {
  return runCommand("gh", args, cwd, options);
}

export function ghApiArgsOrThrow(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
): string[] {
  const args = githubApiArgs(primaryRoot, remote, endpointSuffix);
  if (!args) {
    throw new FactoryError("GITHUB_API_ERROR", "unable to resolve a safe GitHub repository target");
  }
  return ["api", ...args];
}

export type GhApiJsonAttempt =
  | { ok: true; value: unknown }
  | {
      ok: false;
      reason: "target" | "command" | "parse";
      stdout: string;
      stderr: string;
    };

export function ghApiJsonAttempt(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
): GhApiJsonAttempt {
  const args = githubApiArgs(primaryRoot, remote, endpointSuffix);
  if (!args) return { ok: false, reason: "target", stdout: "", stderr: "" };
  const result = gh(["api", ...args], primaryRoot, { allowFailure: true });
  if (!result.ok || !result.stdout.trim()) {
    return { ok: false, reason: "command", stdout: result.stdout, stderr: result.stderr };
  }
  try {
    return { ok: true, value: JSON.parse(result.stdout) as unknown };
  } catch {
    return { ok: false, reason: "parse", stdout: result.stdout, stderr: result.stderr };
  }
}

export function ghApiJson(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
  failureContext: string,
): unknown {
  let args: string[];
  try {
    args = ghApiArgsOrThrow(primaryRoot, remote, endpointSuffix);
  } catch (error) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to resolve a safe GitHub repository target for ${failureContext}`,
      { cause: error },
    );
  }
  const result = gh(args, primaryRoot, { allowFailure: true });
  if (!result.ok || !result.stdout.trim()) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to load ${failureContext} through the GitHub API`,
    );
  }
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to parse ${failureContext} returned by the GitHub API`,
      { cause: error },
    );
  }
}

export function ghApiMutation(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
  method: "POST" | "DELETE" | "PATCH",
  fields: string[],
  failureContext: string,
): unknown {
  const args = ghApiArgsOrThrow(primaryRoot, remote, endpointSuffix).concat([
    "--method",
    method,
    ...fields.flatMap((field) => ["--field", field]),
  ]);
  const result = gh(args, primaryRoot, { allowFailure: true });
  if (!result.ok) throw new FactoryError("GITHUB_API_ERROR", failureContext);
  if (!result.stdout.trim()) return undefined;
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch {
    return undefined;
  }
}

export function ghRepoArgs(primaryRoot: string, remote: string): string[] {
  return githubRepoArgs(primaryRoot, remote);
}

export function ghUserLogin(primaryRoot: string): string | undefined {
  const result = gh(["api", "user"], primaryRoot, { allowFailure: true });
  if (!result.ok) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as { login?: unknown };
    return typeof parsed.login === "string" ? parsed.login : undefined;
  } catch {
    return undefined;
  }
}
