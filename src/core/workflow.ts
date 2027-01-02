import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { appendAuditEntry, type AuditOutcome } from "./audit.js";
import { assertApprovedModel, type FactoryConfig } from "./config.js";
import { FactoryError } from "./errors.js";
import { canonicalJson, isRecord } from "./json-util.js";
import { JSON_TYPE_PREFIX } from "./package-meta.js";
import {
  verifyGuardSentinel,
  writeGuardSentinel,
  WORKFLOW_RUN_ID_PATTERN,
  WORKFLOW_STEP_ID_PATTERN,
} from "./workflow-sentinels.js";

export const WORKFLOW_SCHEMA_VERSION = 1;
export const WORKFLOW_DEFAULT_RELATIVE_PATH = ".factory/workflow.json";
export const WORKFLOW_VALIDATE_TYPE = `${JSON_TYPE_PREFIX}.workflow-validate`;
export const WORKFLOW_RUN_TYPE = `${JSON_TYPE_PREFIX}.workflow-run`;

export const WORKFLOW_EXIT_PASS = 0;
export const WORKFLOW_EXIT_FAIL = 1;
export const WORKFLOW_EXIT_PUNCH_TO_HUMAN = 2;

const MAX_STEPS = 50;
const MAX_STEP_ARGV = 64;
const MAX_STEP_ARG_LENGTH = 1000;
const MAX_RERUNS = 3;
const MAX_EXECUTIONS = 100;
const MAX_HANDOFF_SCHEMA_CHARS = 4000;
const STEP_OUTPUT_CAPTURE_LIMIT = 8 * 1024 * 1024;

export type WorkflowStepType = "agent" | "guard" | "human";
export type WorkflowRunOutcome = AuditOutcome;
export type WorkflowStepPermissions = "read-only";

export interface WorkflowBaseStep {
  id: string;
  type: WorkflowStepType;
  /** Next step id after a successful attempt; absent means the run passes. */
  onSuccess?: string;
  /** Fallback step id after reruns are exhausted; absent means fail_workflow. */
  onFail?: string;
}

export interface WorkflowExecutableStep extends WorkflowBaseStep {
  type: "agent" | "guard";
  command: string[];
  model?: string;
  permissions?: WorkflowStepPermissions;
  requiresSentinel?: string;
  emitsSentinel?: boolean;
  handoffSchema?: Record<string, unknown>;
  maxReruns?: number;
}

export interface WorkflowHumanStep {
  id: string;
  type: "human";
  note?: string;
}

export type WorkflowStep = WorkflowExecutableStep | WorkflowHumanStep;

export interface WorkflowDefinition {
  schemaVersion: typeof WORKFLOW_SCHEMA_VERSION;
  steps: WorkflowStep[];
}

export interface WorkflowValidationResult {
  file: string;
  valid: boolean;
  problems: string[];
  steps: string[];
}

export interface WorkflowStepExecution {
  step: string;
  stepType: WorkflowStepType;
  attempt: "first-pass" | "rerun";
  outcome: AuditOutcome;
  exitCode: number | null;
  detailCode?: string;
}

export interface WorkflowRunResult {
  runId: string;
  file: string;
  dryRun: boolean;
  outcome: WorkflowRunOutcome;
  exitCode: number;
  executions: WorkflowStepExecution[];
  issueNumber?: number;
  intentionalFailure: boolean;
}

function stepPatternMessage(value: unknown): string | undefined {
  if (typeof value !== "string" || !WORKFLOW_STEP_ID_PATTERN.test(value)) {
    return "step id must be 1-200 lowercase characters: letters, digits, . _ -";
  }
  return undefined;
}

function readStringField(
  record: Record<string, unknown>,
  field: string,
  problems: string[],
  where: string,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    problems.push(`${where}: ${field} must be a string of 1-200 characters`);
    return undefined;
  }
  return value;
}

function validateCommand(value: unknown, problems: string[], where: string): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEP_ARGV) {
    problems.push(`${where}: command must be an argv array of 1-${MAX_STEP_ARGV} entries`);
    return undefined;
  }
  for (const [index, arg] of value.entries()) {
    if (typeof arg !== "string" || arg.length === 0 || arg.length > MAX_STEP_ARG_LENGTH) {
      problems.push(
        `${where}: command[${index}] must be a string of 1-${MAX_STEP_ARG_LENGTH} characters`,
      );
      return undefined;
    }
  }
  return value as string[];
}

function validateHandoffSchemaValue(
  value: unknown,
  problems: string[],
  where: string,
): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    problems.push(`${where}: handoffSchema must be an object`);
    return undefined;
  }
  if (JSON.stringify(value).length > MAX_HANDOFF_SCHEMA_CHARS) {
    problems.push(
      `${where}: handoffSchema exceeds ${MAX_HANDOFF_SCHEMA_CHARS} serialized characters`,
    );
    return undefined;
  }
  const schemaProblem = describeHandoffSchemaProblem(value);
  if (schemaProblem !== undefined) {
    problems.push(`${where}: handoffSchema is invalid: ${schemaProblem}`);
    return undefined;
  }
  return value;
}

const HANDOFF_TYPES = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

function describeHandoffSchemaProblem(
  schema: Record<string, unknown>,
  depth = 0,
): string | undefined {
  if (depth > 8) return "nesting exceeds 8 levels";
  if (schema.type !== undefined) {
    if (typeof schema.type !== "string" || !HANDOFF_TYPES.has(schema.type)) {
      return `type must be one of: ${[...HANDOFF_TYPES].join(", ")}`;
    }
  }
  if (schema.required !== undefined) {
    if (
      !Array.isArray(schema.required) ||
      schema.required.some((entry) => typeof entry !== "string")
    ) {
      return "required must be an array of property names";
    }
  }
  if (schema.properties !== undefined) {
    if (!isRecord(schema.properties)) return "properties must be an object";
    for (const [key, value] of Object.entries(schema.properties)) {
      if (!isRecord(value)) return `properties.${key} must be a schema object`;
      const problem = describeHandoffSchemaProblem(value, depth + 1);
      if (problem !== undefined) return `properties.${key}: ${problem}`;
    }
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== "boolean"
  ) {
    return "additionalProperties must be a boolean";
  }
  if (schema.items !== undefined) {
    if (!isRecord(schema.items)) return "items must be a schema object";
    const problem = describeHandoffSchemaProblem(schema.items, depth + 1);
    if (problem !== undefined) return `items: ${problem}`;
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) {
    return "enum must be an array";
  }
  return undefined;
}

/**
 * Minimal deterministic JSON-schema subset for step handoff validation:
 * `type`, `required`, `properties`, `additionalProperties`, `items`, `enum`.
 * This is deliberate structural checking, not a full JSON Schema implementation.
 */
export function validateHandoff(schema: Record<string, unknown>, document: unknown): boolean {
  const type = schema.type as string | undefined;
  if (type !== undefined) {
    if (type === "object" && !isRecord(document)) return false;
    if (type === "array" && !Array.isArray(document)) return false;
    if (type === "string" && typeof document !== "string") return false;
    if (type === "number" && (typeof document !== "number" || !Number.isFinite(document)))
      return false;
    if (type === "integer" && !Number.isInteger(document)) return false;
    if (type === "boolean" && typeof document !== "boolean") return false;
    if (type === "null" && document !== null) return false;
  }
  if (
    schema.enum !== undefined &&
    !(schema.enum as unknown[]).some((entry) => canonicalJson(entry) === canonicalJson(document))
  ) {
    return false;
  }
  if (isRecord(document)) {
    const required = (schema.required as string[] | undefined) ?? [];
    for (const key of required) {
      if (!Object.hasOwn(document, key)) return false;
    }
    const properties = (schema.properties as Record<string, Record<string, unknown>>) ?? {};
    for (const [key, child] of Object.entries(properties)) {
      if (document[key] !== undefined && !validateHandoff(child, document[key])) return false;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(document)) {
        if (!Object.hasOwn(properties, key)) return false;
      }
    }
  }
  if (Array.isArray(document) && isRecord(schema.items)) {
    for (const item of document) {
      if (!validateHandoff(schema.items, item)) return false;
    }
  }
  return true;
}

const EXECUTABLE_FIELDS = new Set([
  "id",
  "type",
  "command",
  "model",
  "permissions",
  "requiresSentinel",
  "emitsSentinel",
  "handoffSchema",
  "maxReruns",
  "onSuccess",
  "onFail",
]);
const HUMAN_FIELDS = new Set(["id", "type", "note"]);

function validateStep(
  raw: unknown,
  index: number,
  config: Pick<FactoryConfig, "security">,
  problems: string[],
): WorkflowStep | undefined {
  const where = `steps[${index}]`;
  if (!isRecord(raw)) {
    problems.push(`${where}: step must be an object`);
    return undefined;
  }
  const idProblem = stepPatternMessage(raw.id);
  if (idProblem !== undefined) {
    problems.push(`${where}: ${idProblem}`);
    return undefined;
  }
  const id = raw.id as string;
  const stepWhere = `step "${id}"`;
  const type = raw.type;
  if (type !== "agent" && type !== "guard" && type !== "human") {
    problems.push(`${stepWhere}: type must be agent, guard, or human`);
    return undefined;
  }
  if (type === "human") {
    for (const key of Object.keys(raw)) {
      if (!HUMAN_FIELDS.has(key)) {
        problems.push(`${stepWhere}: field ${key} is not permitted on human steps`);
      }
    }
    const step: WorkflowHumanStep = { id, type };
    const note = readStringField(raw, "note", problems, stepWhere);
    if (note !== undefined) step.note = note;
    return step;
  }
  for (const key of Object.keys(raw)) {
    if (!EXECUTABLE_FIELDS.has(key)) {
      problems.push(`${stepWhere}: unknown field ${key}`);
    }
  }
  const command = validateCommand(raw.command, problems, stepWhere);
  if (raw.emitsSentinel !== undefined) {
    if (type !== "guard" || typeof raw.emitsSentinel !== "boolean") {
      problems.push(`${stepWhere}: emitsSentinel is only permitted on guard steps`);
    }
  }
  let permissions: WorkflowStepPermissions | undefined;
  if (raw.permissions !== undefined) {
    if (raw.permissions === "read-only") permissions = "read-only";
    else problems.push(`${stepWhere}: permissions must be "read-only"`);
  }
  let maxReruns: number | undefined;
  if (raw.maxReruns !== undefined) {
    if (Number.isInteger(raw.maxReruns) && (raw.maxReruns as number) >= 0) {
      if ((raw.maxReruns as number) > MAX_RERUNS) {
        problems.push(`${stepWhere}: maxReruns must be at most ${MAX_RERUNS}`);
      } else {
        maxReruns = raw.maxReruns as number;
      }
    } else {
      problems.push(`${stepWhere}: maxReruns must be a non-negative integer`);
    }
  }
  const model = readStringField(raw, "model", problems, stepWhere);
  if (type === "agent") {
    try {
      assertApprovedModel(config, model);
    } catch (error) {
      problems.push(`${stepWhere}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (model !== undefined) {
    problems.push(`${stepWhere}: model is only permitted on agent steps`);
  }
  const onSuccess = readStringField(raw, "onSuccess", problems, stepWhere);
  const onFail = readStringField(raw, "onFail", problems, stepWhere);
  const requiresSentinel = readStringField(raw, "requiresSentinel", problems, stepWhere);
  const handoffSchema =
    raw.handoffSchema === undefined
      ? undefined
      : validateHandoffSchemaValue(raw.handoffSchema, problems, stepWhere);
  if (command === undefined) return undefined;
  const step: WorkflowExecutableStep = { id, type, command };
  if (model !== undefined) step.model = model;
  if (permissions !== undefined) step.permissions = permissions;
  if (requiresSentinel !== undefined) step.requiresSentinel = requiresSentinel;
  if (raw.emitsSentinel === true) step.emitsSentinel = true;
  if (handoffSchema !== undefined) step.handoffSchema = handoffSchema;
  if (maxReruns !== undefined) step.maxReruns = maxReruns;
  if (onSuccess !== undefined) step.onSuccess = onSuccess;
  if (onFail !== undefined) step.onFail = onFail;
  return step;
}

/**
 * Deterministically validates unknown input as a `schemaVersion: 1` workflow
 * document, collecting every problem rather than failing on the first so
 * `workflow validate` can report them all.
 */
export function validateWorkflowDocument(
  input: unknown,
  config: Pick<FactoryConfig, "security">,
): { workflow?: WorkflowDefinition; problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(input)) {
    return { problems: ["workflow document must be a JSON object"] };
  }
  if (input.schemaVersion !== WORKFLOW_SCHEMA_VERSION) {
    problems.push("schemaVersion must be 1");
  }
  for (const key of Object.keys(input)) {
    if (key !== "schemaVersion" && key !== "$schema" && key !== "steps") {
      problems.push(`unknown field ${key}`);
    }
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    problems.push("steps must be a non-empty array");
    return { problems };
  }
  if (input.steps.length > MAX_STEPS) {
    problems.push(`steps must contain at most ${MAX_STEPS} entries`);
  }
  const steps: WorkflowStep[] = [];
  for (const [index, raw] of (input.steps as unknown[]).entries()) {
    const step = validateStep(raw, index, config, problems);
    if (step !== undefined) steps.push(step);
  }
  const byId = new Map<string, WorkflowStep>();
  for (const step of steps) {
    if (byId.has(step.id)) problems.push(`duplicate step id "${step.id}"`);
    byId.set(step.id, step);
  }
  for (const step of steps) {
    if (step.type === "human") continue;
    for (const [field, target] of [
      ["onSuccess", step.onSuccess],
      ["onFail", step.onFail],
      ["requiresSentinel", step.requiresSentinel],
    ] as const) {
      if (target === undefined) continue;
      const resolved = byId.get(target);
      if (resolved === undefined) {
        problems.push(`step "${step.id}": ${field} targets unknown step "${target}"`);
        continue;
      }
      if (field === "onFail" && resolved.type === "human") {
        problems.push(`step "${step.id}": onFail must not route to a human step`);
      }
      if (field === "requiresSentinel") {
        if (resolved.type !== "guard") {
          problems.push(`step "${step.id}": requiresSentinel targets non-guard step "${target}"`);
        } else if (resolved.emitsSentinel !== true) {
          problems.push(
            `step "${step.id}": requiresSentinel target "${target}" does not emitsSentinel`,
          );
        }
      }
    }
  }
  return problems.length === 0 ? { workflow: { schemaVersion: 1, steps }, problems } : { problems };
}

export function resolveWorkflowFile(projectRoot: string, file?: string): string {
  if (file === undefined) return path.join(projectRoot, WORKFLOW_DEFAULT_RELATIVE_PATH);
  const resolved = path.resolve(projectRoot, file);
  const root = path.resolve(projectRoot);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "workflow file must resolve inside the project checkout",
    );
  }
  if (existsSync(resolved) && statSync(resolved).isDirectory()) {
    throw new FactoryError("INVALID_INPUT", `workflow file is a directory: ${resolved}`);
  }
  return resolved;
}

export function loadWorkflowDocument(filePath: string): unknown {
  if (!existsSync(filePath)) {
    throw new FactoryError("INVALID_INPUT", `workflow file does not exist: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch {
    throw new FactoryError("INVALID_INPUT", `workflow file is not valid JSON: ${filePath}`);
  }
}

export function validateWorkflowFile(
  projectRoot: string,
  config: Pick<FactoryConfig, "security">,
  file?: string,
): WorkflowValidationResult {
  const resolved = resolveWorkflowFile(projectRoot, file);
  const input = loadWorkflowDocument(resolved);
  const { workflow, problems } = validateWorkflowDocument(input, config);
  return {
    file: resolved,
    valid: problems.length === 0,
    problems,
    steps: workflow?.steps.map((step) => step.id) ?? [],
  };
}

function loadValidWorkflow(
  projectRoot: string,
  config: Pick<FactoryConfig, "security">,
  file?: string,
): { workflow: WorkflowDefinition; file: string } {
  const resolved = resolveWorkflowFile(projectRoot, file);
  const { workflow, problems } = validateWorkflowDocument(loadWorkflowDocument(resolved), config);
  if (workflow === undefined) {
    throw new FactoryError(
      "INVALID_INPUT",
      `workflow file is invalid:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
  return { workflow, file: resolved };
}

function sha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

interface AgentUsage {
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

function parseStepDocument(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * Extracts honestly reported agent usage from a step's parsed JSON handoff.
 * A `usage` object may carry `model`, `inputTokens`, `outputTokens`, and
 * `costUsd`; malformed or absent usage returns undefined so the audit record
 * marks `usageUnavailable` rather than fabricating figures.
 */
function extractAgentUsage(document: unknown): AgentUsage | undefined {
  if (!isRecord(document) || !isRecord(document.usage)) return undefined;
  const usage = document.usage;
  const result: AgentUsage = {};
  let present = false;
  if (usage.model !== undefined) {
    if (typeof usage.model !== "string" || usage.model.length === 0 || usage.model.length > 200) {
      return undefined;
    }
    result.model = usage.model;
    present = true;
  }
  for (const key of ["inputTokens", "outputTokens", "costUsd"] as const) {
    const value = usage[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    result[key] = value;
    present = true;
  }
  return present ? result : undefined;
}

export interface RunWorkflowOptions {
  file?: string;
  issueNumber?: number;
  runId?: string;
  dryRun?: boolean;
  intentionalFailure?: boolean;
}

/**
 * Executes a validated declarative workflow. Steps run as argv arrays without
 * shell interpolation; `requiresSentinel` gates on verified guard sentinels,
 * `permissions: "read-only"` sets `SFACTORY_READ_ONLY=1`, each executed attempt
 * appends a hash-chained audit entry with digest-only input/output evidence,
 * and reaching a `human` step punches out with exit code 2.
 */
export function runWorkflow(
  projectRoot: string,
  config: Pick<FactoryConfig, "security">,
  options: RunWorkflowOptions = {},
): WorkflowRunResult {
  const { workflow, file } = loadValidWorkflow(projectRoot, config, options.file);
  const runId = options.runId ?? `wf-${randomUUID()}`;
  if (!WORKFLOW_RUN_ID_PATTERN.test(runId)) {
    throw new FactoryError(
      "INVALID_INPUT",
      "--run-id must be 1-200 characters: letters, digits, . _ -",
    );
  }
  // Intentional-failure runs (red-team/guard validation) tag every entry so
  // audit report separates them from accidental failures.
  const intentionalFailure = options.intentionalFailure === true;
  if (options.dryRun === true) {
    return {
      runId,
      file,
      dryRun: true,
      outcome: "pass",
      exitCode: WORKFLOW_EXIT_PASS,
      executions: [],
      ...(options.issueNumber !== undefined ? { issueNumber: options.issueNumber } : {}),
      intentionalFailure,
    };
  }
  const issueNumber = options.issueNumber;
  const byId = new Map(workflow.steps.map((step) => [step.id, step]));
  const executions: WorkflowStepExecution[] = [];
  const finish = (outcome: WorkflowRunOutcome): WorkflowRunResult => ({
    runId,
    file,
    dryRun: false,
    intentionalFailure,
    outcome,
    exitCode:
      outcome === "pass"
        ? WORKFLOW_EXIT_PASS
        : outcome === "punch_to_human"
          ? WORKFLOW_EXIT_PUNCH_TO_HUMAN
          : WORKFLOW_EXIT_FAIL,
    executions,
    ...(issueNumber !== undefined ? { issueNumber } : {}),
  });

  const record = (input: {
    step: WorkflowStep;
    attempt: "first-pass" | "rerun";
    outcome: AuditOutcome;
    exitCode: number | null;
    inputHash: string;
    outputHash?: string;
    detailCode?: string;
    usage?: AgentUsage;
  }): void => {
    const { step, attempt, outcome, exitCode } = input;
    executions.push({
      step: step.id,
      stepType: step.type,
      attempt,
      outcome,
      exitCode,
      ...(input.detailCode !== undefined ? { detailCode: input.detailCode } : {}),
    });
    appendAuditEntry(projectRoot, {
      runId,
      step: step.id,
      stepType: step.type,
      attempt,
      outcome,
      intentionalFailure,
      exitCode,
      ...(issueNumber !== undefined ? { issueNumber } : {}),
      inputHash: input.inputHash,
      ...(input.outputHash !== undefined ? { outputHash: input.outputHash } : {}),
      ...(input.detailCode !== undefined ? { detailCode: input.detailCode } : {}),
      ...(step.type === "agent"
        ? input.usage === undefined
          ? { usageUnavailable: true }
          : {
              model: input.usage.model ?? step.model,
              ...(input.usage.inputTokens !== undefined
                ? { inputTokens: input.usage.inputTokens }
                : {}),
              ...(input.usage.outputTokens !== undefined
                ? { outputTokens: input.usage.outputTokens }
                : {}),
              ...(input.usage.costUsd !== undefined ? { costUsd: input.usage.costUsd } : {}),
            }
        : {}),
    });
  };

  let current: WorkflowStep | undefined = workflow.steps[0];
  while (current !== undefined) {
    const step = current;
    if (executions.length >= MAX_EXECUTIONS) {
      record({
        step,
        attempt: "first-pass",
        outcome: "fail_workflow",
        exitCode: null,
        inputHash: sha256Hex(JSON.stringify({ limit: MAX_EXECUTIONS })),
        detailCode: "EXECUTION_LIMIT",
      });
      return finish("fail_workflow");
    }
    if (step.type === "human") {
      record({
        step,
        attempt: "first-pass",
        outcome: "punch_to_human",
        exitCode: WORKFLOW_EXIT_PUNCH_TO_HUMAN,
        inputHash: sha256Hex(JSON.stringify({ note: step.note ?? null })),
        detailCode: "PUNCH_TO_HUMAN",
      });
      return finish("punch_to_human");
    }
    if (step.requiresSentinel !== undefined) {
      try {
        verifyGuardSentinel(projectRoot, {
          runId,
          stepId: step.requiresSentinel,
          ...(issueNumber !== undefined ? { issueNumber } : {}),
        });
      } catch {
        record({
          step,
          attempt: "first-pass",
          outcome: "fail_workflow",
          exitCode: null,
          inputHash: sha256Hex(JSON.stringify({ requiresSentinel: step.requiresSentinel })),
          detailCode: "SENTINEL_REFUSED",
        });
        return finish("fail_workflow");
      }
    }
    const maxReruns = step.maxReruns ?? 0;
    let succeeded = false;
    let lastOutputHash: string | undefined;
    for (let attemptIndex = 0; attemptIndex <= maxReruns; attemptIndex += 1) {
      const attempt = attemptIndex === 0 ? ("first-pass" as const) : ("rerun" as const);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        SFACTORY_WORKFLOW_RUN_ID: runId,
        SFACTORY_WORKFLOW_STEP_ID: step.id,
        ...(issueNumber !== undefined ? { SFACTORY_WORKFLOW_ISSUE: String(issueNumber) } : {}),
      };
      if (step.permissions === "read-only") env.SFACTORY_READ_ONLY = "1";
      else delete env.SFACTORY_READ_ONLY;
      const spawned = spawnSync(step.command[0]!, step.command.slice(1), {
        cwd: projectRoot,
        env,
        encoding: "utf8",
        maxBuffer: STEP_OUTPUT_CAPTURE_LIMIT,
        shell: false,
      });
      const stdout = typeof spawned.stdout === "string" ? spawned.stdout : "";
      const stderr = typeof spawned.stderr === "string" ? spawned.stderr : "";
      const exitCode = typeof spawned.status === "number" ? spawned.status : null;
      const outputHash = sha256Hex(`${stdout} ${stderr}`);
      lastOutputHash = outputHash;
      const document = parseStepDocument(stdout);
      const handoffOk =
        step.handoffSchema === undefined ||
        (document !== undefined && validateHandoff(step.handoffSchema, document));
      const passed = spawned.error === undefined && exitCode === 0 && handoffOk;
      const detailCode =
        spawned.error !== undefined
          ? "SPAWN_FAILED"
          : exitCode !== 0
            ? "STEP_NONZERO_EXIT"
            : !handoffOk
              ? "HANDOFF_INVALID"
              : undefined;
      record({
        step,
        attempt,
        outcome: passed ? "pass" : "fail_workflow",
        exitCode,
        inputHash: sha256Hex(JSON.stringify({ argv: step.command })),
        outputHash,
        ...(detailCode !== undefined ? { detailCode } : {}),
        usage: step.type === "agent" ? extractAgentUsage(document) : undefined,
      });
      if (passed) {
        succeeded = true;
        break;
      }
    }
    if (succeeded) {
      if (step.emitsSentinel === true) {
        try {
          writeGuardSentinel(projectRoot, {
            runId,
            stepId: step.id,
            ...(issueNumber !== undefined ? { issueNumber } : {}),
            outputHash: lastOutputHash ?? sha256Hex(""),
          });
        } catch {
          record({
            step,
            attempt: "first-pass",
            outcome: "fail_workflow",
            exitCode: null,
            inputHash: sha256Hex(JSON.stringify({ emitsSentinel: step.id })),
            detailCode: "SENTINEL_WRITE_REFUSED",
          });
          return finish("fail_workflow");
        }
      }
      current = step.onSuccess !== undefined ? byId.get(step.onSuccess) : undefined;
      continue;
    }
    if (step.onFail !== undefined) {
      current = byId.get(step.onFail);
      continue;
    }
    return finish("fail_workflow");
  }
  return finish("pass");
}
