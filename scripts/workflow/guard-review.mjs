#!/usr/bin/env node
// guard-review: deterministic gate confirming fresh review evidence exists for
// the pull request produced by the run. Runs
// `sfactory pr inspect <pr> --json` by default (PR number from
// SFACTORY_WORKFLOW_PR); SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND (JSON argv
// array) injects an offline/stub command for tests. Fails closed unless the
// review is fresh, carries well-formed severity metadata, and has no
// critical/high findings.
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
const summary = review.severitySummary ?? document?.severitySummary;
const counts = summary?.severityCounts;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
if (
  summary === null ||
  typeof summary !== "object" ||
  counts === null ||
  typeof counts !== "object" ||
  !["critical", "high", "medium", "low"].every((key) => isCount(counts[key])) ||
  !isCount(summary.blockingFindings) ||
  summary.blockingFindings !== counts.critical + counts.high
) {
  fail("review", "review severity metadata is missing or malformed");
}
if (summary.blockingFindings > 0) {
  fail("review", `review has ${summary.blockingFindings} blocking (critical/high) finding(s)`);
}
emit({
  status: "ok",
  check: "review",
  issue: ctx.issue,
  readOnly: ctx.readOnly,
});
