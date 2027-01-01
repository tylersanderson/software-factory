#!/usr/bin/env node
// guard-spec: deterministic gate confirming the workflow issue's approved spec
// is still implementation-allowed. Runs `sfactory issue inspect <issue> --json`
// by default; SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND (JSON argv array) injects an
// offline/stub command for tests.
import { commandFromEnv, emit, fail, parseJsonDocument, runArgv, workflowContext } from "./lib.mjs";

const ctx = workflowContext();
let argv;
try {
  argv = commandFromEnv("SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND");
} catch (error) {
  fail("spec", error.message);
}
if (argv === undefined) {
  if (ctx.issue === undefined) {
    fail("spec", "SFACTORY_WORKFLOW_ISSUE is required for the default spec inspection");
  }
  argv = [process.execPath, "dist/cli.js", "issue", "inspect", String(ctx.issue), "--json"];
}

const result = runArgv(argv);
if (result.error !== undefined || result.exitCode !== 0) {
  fail(
    "spec",
    result.error !== undefined
      ? `spawn failed: ${result.error.message}`
      : `spec inspection exited ${result.exitCode}`,
  );
}
const document = parseJsonDocument(result.stdout);
if (document?.implementationAllowed !== true) {
  fail("spec", "issue spec is not implementation-allowed");
}
emit({
  status: "ok",
  check: "spec",
  issue: ctx.issue,
  readOnly: ctx.readOnly,
});
