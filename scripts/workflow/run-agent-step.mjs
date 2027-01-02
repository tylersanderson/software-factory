#!/usr/bin/env node
// Agent step wrapper for .factory/workflow.json. Invokes the agent executable
// described by SFACTORY_WORKFLOW_AGENT_COMMAND (a JSON argv array, injected for
// offline tests and per-host configuration) without shell interpolation, then
// emits a JSON handoff on stdout. Usage is forwarded only when the agent
// reports a well-formed `usage` object; otherwise it is omitted so the runner
// records usageUnavailable rather than fabricated figures.
import { commandFromEnv, emit, fail, parseJsonDocument, runArgv, workflowContext } from "./lib.mjs";

const ctx = workflowContext();
let argv;
try {
  argv = commandFromEnv("SFACTORY_WORKFLOW_AGENT_COMMAND");
} catch (error) {
  fail(undefined, error.message);
}
if (argv === undefined) {
  fail(
    undefined,
    "SFACTORY_WORKFLOW_AGENT_COMMAND is unset; provide a JSON argv array for the agent executable",
  );
}

const result = runArgv(argv);
if (result.error !== undefined || result.exitCode !== 0) {
  emit({
    status: "error",
    step: ctx.stepId,
    reason:
      result.error !== undefined
        ? `spawn failed: ${result.error.message}`
        : `agent exited ${result.exitCode}`,
  });
  process.exit(1);
}

const child = parseJsonDocument(result.stdout);
if (child !== undefined && child.status !== undefined && child.status !== "ok") {
  emit({
    status: "error",
    step: ctx.stepId,
    reason: `agent reported status ${JSON.stringify(child.status)}`,
  });
  process.exit(1);
}
const handoff = {
  status: "ok",
  step: ctx.stepId,
  runId: ctx.runId,
  readOnly: ctx.readOnly,
};
if (child !== undefined && child.usage !== null && typeof child.usage === "object") {
  handoff.usage = child.usage;
}
if (child !== undefined && typeof child.summary === "string") {
  handoff.summary = child.summary;
}
emit(handoff);
