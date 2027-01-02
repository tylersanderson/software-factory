// Shared helpers for scripts/workflow step entrypoints. These scripts run under
// `sfactory workflow run` as argv arrays (no shell), reading SFACTORY_WORKFLOW_*
// and SFACTORY_READ_ONLY from the environment set by the runner.
import { spawnSync } from "node:child_process";

export function workflowContext() {
  const issueRaw = process.env.SFACTORY_WORKFLOW_ISSUE;
  const issue = issueRaw === undefined ? undefined : Number(issueRaw);
  return {
    runId: process.env.SFACTORY_WORKFLOW_RUN_ID,
    stepId: process.env.SFACTORY_WORKFLOW_STEP_ID,
    issue: Number.isInteger(issue) ? issue : undefined,
    readOnly: process.env.SFACTORY_READ_ONLY === "1",
  };
}

export function emit(document) {
  process.stdout.write(`${JSON.stringify(document)}\n`);
}

export function fail(check, reason) {
  emit({ status: "error", ...(check ? { check } : {}), reason });
  process.exit(1);
}

/**
 * Parses an environment variable as a JSON argv array (array of non-empty
 * strings). Returns undefined when unset; throws on malformed input so callers
 * fail honestly rather than guessing.
 */
export function commandFromEnv(name) {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be a JSON argv array`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some((arg) => typeof arg !== "string" || arg.length === 0)
  ) {
    throw new Error(`${name} must be a JSON argv array of non-empty strings`);
  }
  return parsed;
}

/** Executes an argv array without a shell and captures stdout/stderr. */
export function runArgv(argv) {
  const spawned = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    shell: false,
    env: process.env,
  });
  return {
    error: spawned.error,
    exitCode: typeof spawned.status === "number" ? spawned.status : null,
    stdout: typeof spawned.stdout === "string" ? spawned.stdout : "",
    stderr: typeof spawned.stderr === "string" ? spawned.stderr : "",
  };
}

export function parseJsonDocument(stdout) {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}
