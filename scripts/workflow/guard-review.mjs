#!/usr/bin/env node
// guard-review: deterministic gate confirming fresh review evidence exists for
// the pull request produced by the run. Runs
// `sfactory pr inspect <pr> --json` by default (PR number from
// SFACTORY_WORKFLOW_PR); SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND (JSON argv
// array) injects an offline/stub command for tests.
import { commandFromEnv, emit, fail, parseJsonDocument, runArgv, workflowContext } from "./lib.mjs";

const ctx = workflowContext();
let argv;
try {
  argv = commandFromEnv("SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND");
} catch (error) {
  fail("review", error.message);
}
if (argv === undefined) {
  const pr = process.env.SFACTORY_WORKFLOW_PR;
  if (pr === undefined || !/^[0-9]+$/.test(pr)) {
    fail("review", "SFACTORY_WORKFLOW_PR is required for the default review inspection");
  }
  argv = [process.execPath, "dist/cli.js", "pr", "inspect", pr, "--json"];
}

const result = runArgv(argv);
if (result.error !== undefined || result.exitCode !== 0) {
  fail(
    "review",
    result.error !== undefined
      ? `spawn failed: ${result.error.message}`
      : `review inspection exited ${result.exitCode}`,
  );
}
const document = parseJsonDocument(result.stdout);
const review = document?.review ?? document?.pr?.review;
if (review?.status !== "fresh") {
  fail("review", "no fresh review evidence recorded for the PR");
}
emit({
  status: "ok",
  check: "review",
  issue: ctx.issue,
  readOnly: ctx.readOnly,
});
