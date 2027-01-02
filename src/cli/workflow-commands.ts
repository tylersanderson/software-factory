import { loadConfig } from "../core/config.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { parsePositiveInteger } from "../core/number.js";
import { sanitizeProcessOutput } from "../core/output-safety.js";
import {
  runWorkflow,
  validateWorkflowFile,
  WORKFLOW_RUN_TYPE,
  WORKFLOW_VALIDATE_TYPE,
  type WorkflowRunResult,
} from "../core/workflow.js";

function printJson(payload: object): void {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...payload }, null, 2)}\n`);
}

function safe(value: string, max = 300): string {
  return sanitizeProcessOutput(value, max);
}

export interface WorkflowValidateFlags {
  file?: string;
  json: boolean;
}

/** Returns the process exit code: 0 valid, 1 invalid definition or error. */
export function workflowValidateCli(cwd: string, flags: WorkflowValidateFlags): number {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const result = validateWorkflowFile(primaryRoot, config, flags.file);
  if (flags.json) {
    printJson({
      type: WORKFLOW_VALIDATE_TYPE,
      file: result.file,
      valid: result.valid,
      steps: result.steps,
      problems: result.problems,
    });
    return result.valid ? 0 : 1;
  }
  if (result.valid) {
    process.stdout.write(
      `Workflow valid: ${safe(result.file)} (${result.steps.length} step(s): ${safe(result.steps.join(", "))})\n`,
    );
    return 0;
  }
  process.stdout.write(`Workflow invalid: ${safe(result.file)}\n`);
  for (const problem of result.problems) {
    process.stdout.write(`  - ${safe(problem)}\n`);
  }
  return 1;
}

export interface WorkflowRunFlags {
  file?: string;
  issue?: string;
  runId?: string;
  dryRun: boolean;
  intentionalFailure: boolean;
  json: boolean;
}

/** Returns the process exit code: 0 pass, 1 fail_workflow, 2 punch_to_human. */
export function workflowRunCli(cwd: string, flags: WorkflowRunFlags): number {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const config = loadConfig(primaryRoot);
  const issueNumber =
    flags.issue !== undefined
      ? parsePositiveInteger(flags.issue, "--issue", "CLI_USAGE")
      : undefined;
  const result: WorkflowRunResult = runWorkflow(primaryRoot, config, {
    ...(flags.file !== undefined ? { file: flags.file } : {}),
    ...(issueNumber !== undefined ? { issueNumber } : {}),
    ...(flags.runId !== undefined ? { runId: flags.runId } : {}),
    dryRun: flags.dryRun,
    intentionalFailure: flags.intentionalFailure,
  });
  if (flags.json) {
    printJson({
      type: WORKFLOW_RUN_TYPE,
      runId: result.runId,
      file: result.file,
      dryRun: result.dryRun,
      intentionalFailure: result.intentionalFailure,
      outcome: result.outcome,
      exitCode: result.exitCode,
      ...(result.issueNumber !== undefined ? { issueNumber: result.issueNumber } : {}),
      executions: result.executions,
    });
    return result.exitCode;
  }
  if (result.dryRun) {
    process.stdout.write(
      `Workflow dry run: ${safe(result.file)} validated; no steps executed (run ${safe(result.runId)})\n`,
    );
    return 0;
  }
  process.stdout.write(
    `Workflow run ${safe(result.runId)}: ${result.outcome} (exit ${result.exitCode})\n`,
  );
  for (const execution of result.executions) {
    const detail = execution.detailCode !== undefined ? ` [${execution.detailCode}]` : "";
    const exit = execution.exitCode !== null ? ` exit=${execution.exitCode}` : "";
    process.stdout.write(
      `  ${safe(execution.step)} (${execution.stepType}, ${execution.attempt}): ${execution.outcome}${exit}${detail}\n`,
    );
  }
  if (result.outcome === "punch_to_human") {
    process.stdout.write(
      "A human step was reached; the workflow pauses for a human decision before it can continue.\n",
    );
  }
  return result.exitCode;
}
