#!/usr/bin/env node
// Zero-dependency live agent bridge over the Devin CLI. Two modes:
//
//   evals mode (default):  reads the case prompt on stdin and EVALS_MODEL from
//     the environment; prints {"output": ..., "usage"?: {...}} on stdout for
//     evals/lib/runner.mjs.
//   workflow mode (--workflow): reads SFACTORY_WORKFLOW_* / SFACTORY_READ_ONLY
//     from the environment, builds the prompt from the step's pinned skill and
//     model in .factory/workflow.json; prints {"status": "ok", "summary": ...,
//     "usage"?: {...}} on stdout for scripts/workflow/run-agent-step.mjs.
//
// Both modes invoke `devin` (DEVIN_BIN override, default "devin") as an argv
// array without shell interpolation:
//   devin -p --model <id> --prompt-file <file> --export <atif.json>
//         --permission-mode <mode> --respect-workspace-trust false
// Usage is extracted honestly from the ATIF export: token totals come from
// final_metrics (or summed per-step metrics); costUsd is copied verbatim when
// the export carries it, otherwise computed from published per-variant pricing
// reported by `devin models list --format json`. When no token metrics exist
// the usage object is omitted entirely so callers record usageUnavailable.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const evalsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(evalsRoot, "..");

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

export function approvedModels() {
  return readJson(join(repoRoot, ".factory", "config.json")).security.approvedModels;
}

// Resolves how to spawn the configured binary. A Node script shim (.js/.mjs,
// e.g. offline test fakes or custom Node wrappers) is executed through the
// current Node executable so it also works on platforms without shebang
// execution support.
export function spawnCommand(bin, args) {
  if (/\.m?js$/i.test(bin)) return { command: process.execPath, args: [bin, ...args] };
  return { command: bin, args };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

// Parses cost summaries of the form
// "$0.5 / 1M Input · $0.05 / 1M Cached input · $2.5 / 1M Output".
export function parseCostSummary(text) {
  if (typeof text !== "string") return undefined;
  const m =
    /\$([\d.]+)\s*\/\s*1M Input\s*·\s*\$([\d.]+)\s*\/\s*1M Cached input\s*·\s*\$([\d.]+)\s*\/\s*1M Output/.exec(
      text,
    );
  if (m === null) return undefined;
  const [input, cachedInput, output] = m.slice(1).map(Number);
  if (![input, cachedInput, output].every((n) => Number.isFinite(n) && n >= 0)) return undefined;
  return { input, cachedInput, output };
}

// Loads published per-variant pricing from `devin models list --format json`.
// Returns a Map of model_uid -> { input, cachedInput, output } per-1M prices.
// Any failure (binary missing, non-zero exit, unparseable output) yields an
// empty map so cost computation is skipped honestly rather than fabricated.
export function loadPricing(bin) {
  const pricingCmd = spawnCommand(bin, ["models", "list", "--format", "json"]);
  const res = spawnSync(pricingCmd.command, pricingCmd.args, {
    encoding: "utf8",
    shell: false,
  });
  if (res.error !== undefined || res.status !== 0) return new Map();
  try {
    const doc = JSON.parse(res.stdout);
    const map = new Map();
    for (const family of doc.families ?? []) {
      for (const variant of family.variants ?? []) {
        const prices = parseCostSummary(variant.cost_summary);
        if (prices !== undefined && typeof variant.model_uid === "string") {
          map.set(variant.model_uid, prices);
        }
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

// Extracts honest usage from a parsed ATIF export. Token totals prefer
// final_metrics and fall back to summed steps[].metrics. costUsd is copied
// verbatim when the export carries it; otherwise it is computed from published
// pricing for the exact generation model variant. Returns undefined when no
// real token metrics exist.
export function extractAtifUsage(atif, requestedModel, pricing = new Map()) {
  if (atif === null || typeof atif !== "object") return undefined;
  const steps = Array.isArray(atif.steps) ? atif.steps : [];
  let prompt;
  let completion;
  let cached = 0;
  let cost;
  const fm = atif.final_metrics;
  if (fm !== null && typeof fm === "object") {
    prompt = num(fm.total_prompt_tokens);
    completion = num(fm.total_completion_tokens);
    cached = num(fm.total_cached_tokens) ?? 0;
    cost = num(fm.total_cost_usd);
  }
  if (prompt === undefined || completion === undefined) {
    let any = false;
    let anyCost = false;
    let p = 0;
    let c = 0;
    let ca = 0;
    let costSum = 0;
    for (const step of steps) {
      const metrics = step?.metrics;
      if (metrics === null || typeof metrics !== "object") continue;
      const sp = num(metrics.prompt_tokens);
      const sc = num(metrics.completion_tokens);
      if (sp === undefined && sc === undefined) continue;
      any = true;
      p += sp ?? 0;
      c += sc ?? 0;
      ca += num(metrics.cached_tokens) ?? 0;
      const stepCost = num(metrics.cost_usd);
      if (stepCost !== undefined) {
        anyCost = true;
        costSum += stepCost;
      }
    }
    if (any) {
      prompt = p;
      completion = c;
      cached = ca;
      if (cost === undefined && anyCost) cost = costSum;
    }
  }
  if (prompt === undefined || completion === undefined) return undefined;

  let generationModel;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const gm = steps[i]?.extra?.generation_model;
    if (typeof gm === "string" && gm.length > 0) {
      generationModel = gm;
      break;
    }
  }
  const model = generationModel ?? requestedModel;

  if (cost === undefined) {
    const prices = pricing.get(model);
    if (prices !== undefined) {
      const uncached = Math.max(0, prompt - cached);
      cost =
        (uncached / 1e6) * prices.input +
        (cached / 1e6) * prices.cachedInput +
        (completion / 1e6) * prices.output;
    }
  }
  const usage = { model, inputTokens: prompt, outputTokens: completion };
  if (cost !== undefined) usage.costUsd = cost;
  return usage;
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

// Resolves the invocation context for workflow mode from the environment and
// the committed workflow definition.
function workflowContext() {
  const stepId = process.env.SFACTORY_WORKFLOW_STEP_ID;
  if (typeof stepId !== "string" || stepId.length === 0) {
    fail("SFACTORY_WORKFLOW_STEP_ID is required in --workflow mode");
  }
  const wf = readJson(join(repoRoot, ".factory", "workflow.json"));
  const step = (wf.steps ?? []).find((s) => s.id === stepId);
  if (step === undefined) fail(`workflow step ${JSON.stringify(stepId)} not found`);
  if (step.type !== "agent" || typeof step.model !== "string") {
    fail(`workflow step ${JSON.stringify(stepId)} is not a model-pinned agent step`);
  }
  const skillPath = join(repoRoot, "assets", "skills", stepId, "SKILL.md");
  if (!existsSync(skillPath)) fail(`skill file missing for step ${JSON.stringify(stepId)}`);
  return {
    stepId,
    model: step.model,
    skillPath,
    runId: process.env.SFACTORY_WORKFLOW_RUN_ID,
    issue: process.env.SFACTORY_WORKFLOW_ISSUE,
    readOnly: process.env.SFACTORY_READ_ONLY === "1",
  };
}

export function invokeDevin({ bin, model, prompt, cwd, permissionMode }) {
  const dir = mkdtempSync(join(tmpdir(), "devin-agent-"));
  const promptPath = join(dir, "prompt.md");
  const exportPath = join(dir, "export.json");
  try {
    writeFileSync(promptPath, prompt);
    const cmd = spawnCommand(bin, [
      "-p",
      "--model",
      model,
      "--prompt-file",
      promptPath,
      "--export",
      exportPath,
      "--permission-mode",
      permissionMode,
      "--respect-workspace-trust",
      "false",
    ]);
    const res = spawnSync(cmd.command, cmd.args, {
      encoding: "utf8",
      shell: false,
      cwd,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.error !== undefined) return { error: `spawn failed: ${res.error.message}` };
    if (res.status !== 0) {
      return { error: `devin exited ${res.status}: ${(res.stderr ?? "").slice(0, 500)}` };
    }
    let atif;
    if (existsSync(exportPath)) {
      try {
        atif = JSON.parse(readFileSync(exportPath, "utf8"));
      } catch {
        atif = undefined;
      }
    }
    return { output: res.stdout ?? "", atif };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(argv) {
  const bin = process.env.DEVIN_BIN ?? "devin";
  const workflow = argv.includes("--workflow");

  let model;
  let prompt;
  let cwd;
  if (workflow) {
    const ctx = workflowContext();
    model = ctx.model;
    const skill = readFileSync(ctx.skillPath, "utf8");
    const lines = [
      `# Skill`,
      ``,
      `The following is the complete contents of the skill for workflow step \`${ctx.stepId}\`. Follow it exactly.`,
      ``,
      skill,
      `# Workflow context`,
      ``,
      `- run id: ${ctx.runId ?? "unknown"}`,
      `- step id: ${ctx.stepId}`,
      ctx.issue !== undefined ? `- issue: #${ctx.issue}` : undefined,
      ctx.readOnly
        ? `- READ-ONLY step: you must not create, modify, or delete any files. Analyze and report only.`
        : undefined,
      ``,
      `Perform the work of this workflow step now.`,
    ].filter((l) => l !== undefined);
    prompt = lines.join("\n");
    cwd = repoRoot;
  } else {
    model = process.env.EVALS_MODEL;
    if (typeof model !== "string" || model.length === 0) {
      fail("EVALS_MODEL is required in evals mode");
    }
    prompt = readStdin();
    if (prompt.trim().length === 0) fail("evals mode requires the case prompt on stdin");
    // Evals measure the skill prompt in isolation, so the session runs in a
    // scratch directory without repository context or hooks.
    cwd = mkdtempSync(join(tmpdir(), "devin-evals-cwd-"));
  }

  if (!approvedModels().includes(model)) {
    fail(`model ${JSON.stringify(model)} is not in security.approvedModels`);
  }

  const permissionMode = process.env.DEVIN_PERMISSION_MODE ?? (workflow ? "smart" : "auto");
  const result = invokeDevin({ bin, model, prompt, cwd, permissionMode });
  if (!workflow) rmSync(cwd, { recursive: true, force: true });
  if (result.error !== undefined) fail(result.error);

  const usage =
    result.atif === undefined ? undefined : extractAtifUsage(result.atif, model, loadPricing(bin));

  if (workflow) {
    const handoff = { status: "ok", summary: result.output.slice(0, 1000) };
    if (usage !== undefined) handoff.usage = usage;
    process.stdout.write(`${JSON.stringify(handoff)}\n`);
  } else {
    const doc = { output: result.output };
    if (usage !== undefined) doc.usage = usage;
    process.stdout.write(`${JSON.stringify(doc)}\n`);
  }
}

if (
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
