#!/usr/bin/env node
// guard-review: deterministic gate confirming fresh review evidence exists for
// the pull request produced by the run. Resolution order (all fail closed):
//   1. SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND (JSON argv array) replaces the
//      entire inspection for offline tests.
//   2. SFACTORY_WORKFLOW_PR set to a positive integer inspects that exact PR
//      (`sfactory pr inspect <pr> --json`); any malformed value fails closed.
//   3. When SFACTORY_WORKFLOW_PR is unset and SFACTORY_WORKFLOW_ISSUE names a
//      valid issue, exactly one open PR linked to the issue is discovered via
//      `gh pr list` (branch name `issue-<n>` or closing keyword `Closes #<n>`,
//      matching sfactory linkage conventions). Zero or multiple matches fail
//      closed — the guard never guesses. SFACTORY_WORKFLOW_GUARD_REVIEW_PR_DISCOVERY_COMMAND
//      (JSON argv array) injects an offline/stub discovery command for tests.
// Fails closed unless the review is fresh, carries well-formed severity
// metadata, and has no critical/high findings.
import { commandFromEnv, emit, fail, parseJsonDocument, runArgv, workflowContext } from "./lib.mjs";

const ctx = workflowContext();

function branchIssue(ref) {
  const match = /(?:^|\/)issue-([1-9]\d{0,9})(?:-|$)/.exec(typeof ref === "string" ? ref : "");
  return match === null ? undefined : Number(match[1]);
}

function closingIssues(body) {
  const numbers = new Set();
  if (typeof body !== "string") return numbers;
  const pattern = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#([1-9]\d*)\b/gi;
  for (const match of body.matchAll(pattern)) numbers.add(Number(match[1]));
  return numbers;
}

function resolvePrNumber() {
  const explicit = process.env.SFACTORY_WORKFLOW_PR;
  if (explicit !== undefined) {
    if (!/^[1-9][0-9]*$/.test(explicit)) {
      fail(
        "review",
        `SFACTORY_WORKFLOW_PR must be a positive integer, got ${JSON.stringify(explicit)}`,
      );
    }
    return explicit;
  }
  if (ctx.issue === undefined) {
    fail(
      "review",
      "SFACTORY_WORKFLOW_PR is unset and SFACTORY_WORKFLOW_ISSUE is unavailable for PR discovery",
    );
  }
  let argv = process.env.SFACTORY_WORKFLOW_GUARD_REVIEW_PR_DISCOVERY_COMMAND;
  if (argv !== undefined) {
    try {
      argv = commandFromEnv("SFACTORY_WORKFLOW_GUARD_REVIEW_PR_DISCOVERY_COMMAND");
    } catch (error) {
      fail("review", error.message);
    }
  } else {
    argv = [
      "gh",
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "number,headRefName,body",
    ];
  }
  const discovery = runArgv(argv);
  if (discovery.error !== undefined || discovery.exitCode !== 0) {
    fail(
      "review",
      discovery.error !== undefined
        ? `PR discovery spawn failed: ${discovery.error.message}`
        : `PR discovery exited ${discovery.exitCode}`,
    );
  }
  let list;
  try {
    list = JSON.parse(discovery.stdout);
  } catch {
    fail("review", "PR discovery output is not valid JSON");
  }
  if (!Array.isArray(list)) {
    fail("review", "PR discovery output is not a JSON array");
  }
  const matches = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    if (!Number.isSafeInteger(item.number) || item.number < 1) continue;
    if (branchIssue(item.headRefName) === ctx.issue || closingIssues(item.body).has(ctx.issue)) {
      matches.push(item.number);
    }
  }
  if (matches.length === 0) {
    fail(
      "review",
      `no open PR found linked to issue #${ctx.issue}; set SFACTORY_WORKFLOW_PR explicitly`,
    );
  }
  if (matches.length > 1) {
    fail(
      "review",
      `multiple open PRs (${matches.map((n) => `#${n}`).join(", ")}) linked to issue #${ctx.issue}; set SFACTORY_WORKFLOW_PR explicitly`,
    );
  }
  return String(matches[0]);
}

let argv;
try {
  argv = commandFromEnv("SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND");
} catch (error) {
  fail("review", error.message);
}
let prNumber;
if (argv === undefined) {
  prNumber = resolvePrNumber();
  argv = [process.execPath, "dist/cli.js", "pr", "inspect", prNumber, "--json"];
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
  ...(prNumber !== undefined ? { pr: Number(prNumber) } : {}),
  readOnly: ctx.readOnly,
});
