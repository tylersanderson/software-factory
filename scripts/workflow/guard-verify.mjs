#!/usr/bin/env node
// guard-verify: deterministic gate running the configured verification command
// for the issue worktree. Runs `sfactory worktree verify <issue>` by default;
// SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND (JSON argv array) injects an
// offline/stub command for tests.
import { commandFromEnv, emit, fail, runArgv, workflowContext } from "./lib.mjs";

const ctx = workflowContext();
let argv;
try {
  argv = commandFromEnv("SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND");
} catch (error) {
  fail("verify", error.message);
}
if (argv === undefined) {
  if (ctx.issue === undefined) {
    fail("verify", "SFACTORY_WORKFLOW_ISSUE is required for the default verification");
  }
  argv = [process.execPath, "dist/cli.js", "worktree", "verify", String(ctx.issue)];
}

const result = runArgv(argv);
if (result.error !== undefined || result.exitCode !== 0) {
  fail(
    "verify",
    result.error !== undefined
      ? `spawn failed: ${result.error.message}`
      : `verification exited ${result.exitCode}`,
  );
}
emit({ status: "ok", check: "verify", issue: ctx.issue, readOnly: ctx.readOnly });
