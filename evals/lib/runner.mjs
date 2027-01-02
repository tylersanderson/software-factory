#!/usr/bin/env node
// Zero-dependency eval runner. Fixture mode is offline and deterministic: each
// case's golden output must pass its rubric and its negative output must not.
// Live mode runs EVALS_AGENT_COMMAND (JSON argv) with the case prompt on stdin;
// the prompt inlines the full skill file contents so prompt edits directly
// affect scores. Scores are computed from rubrics only and usage is reported
// only if the agent supplied it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreOutput } from "./rubrics.mjs";

export const evalsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(evalsRoot, "..");
export const suiteNames = ["factory-spec", "factory-run", "factory-review", "workflow"];

// Rubric checks that parse the output as JSON; cases using them need an
// explicit JSON-only output instruction in the live prompt.
const JSON_RUBRIC_TYPES = new Set([
  "reviewCounts",
  "reviewVerdict",
  "workflowHandoffs",
  "sentinelChain",
  "reviewLoop",
  "exitCode",
  "auditTrace",
]);

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

export function loadSuite(name) {
  const suite = readJson(join(evalsRoot, name, "suite.json"));
  const cases = suite.cases.map((c) => ({
    ...c,
    fixture: readJson(join(evalsRoot, name, c.fixture)),
    rubric: c.rubric.map((r) => ({
      ...r,
      workflowPath: join(repoRoot, ".factory", "workflow.json"),
    })),
  }));
  return { ...suite, cases };
}

export function approvedModels() {
  return readJson(join(repoRoot, ".factory", "config.json")).security.approvedModels;
}

// Default live model per suite: the pinned model of the workflow agent step
// whose id matches the suite name, else the first agent step's model (used
// for the end-to-end `workflow` suite).
export function defaultModelForSuite(name) {
  const wf = readJson(join(repoRoot, ".factory", "workflow.json"));
  const agents = (wf.steps ?? []).filter(
    (s) => s.type === "agent" && typeof s.model === "string" && s.model.length > 0,
  );
  const match = agents.find((s) => s.id === name);
  return (match ?? agents[0])?.model;
}

function skillContents(suite) {
  const path = join(repoRoot, suite.skill);
  if (!existsSync(path)) throw new Error(`skill file missing: ${suite.skill}`);
  return readFileSync(path, "utf8");
}

function buildPrompt(suite, c) {
  const sections = [
    `# Skill\n\nThe following is the complete contents of \`${suite.skill}\`, the skill under evaluation. Follow it exactly.\n\n${skillContents(suite)}`,
    `# Case input\n\n${c.fixture.input}`,
  ];
  if (c.rubric.some((r) => JSON_RUBRIC_TYPES.has(r.type))) {
    sections.push(
      "# Output format\n\nRespond with a single JSON object only. You may wrap it in one ```json fenced code block; do not include any prose outside the JSON.",
    );
  }
  return sections.join("\n\n");
}

export function summarize(report) {
  const passed = report.cases.filter((c) => c.pass).length;
  const total = report.cases.length;
  return {
    ...report,
    passed,
    total,
    passRate: total === 0 ? null : passed / total,
  };
}

export function runFixtureSuite(name) {
  const suite = loadSuite(name);
  const cases = suite.cases.map((c) => {
    const golden = scoreOutput(c.fixture.golden, c.rubric);
    const negative = scoreOutput(c.fixture.negative, c.rubric);
    const pass = golden.passed === golden.total && negative.passed < negative.total;
    return {
      id: c.id,
      pass,
      goldenScore: golden.score,
      negativeRejected: negative.passed < negative.total,
    };
  });
  return summarize({ suite: name, mode: "fixture", cases, pass: cases.every((c) => c.pass) });
}

export function runLiveSuite(name, model, env = process.env) {
  const resolved = model === undefined || model === "" ? defaultModelForSuite(name) : model;
  if (resolved === undefined)
    throw new Error(`no default model for suite ${name}; pass --model <id>`);
  if (!approvedModels().includes(resolved))
    throw new Error(`model ${JSON.stringify(resolved)} is not in security.approvedModels`);
  const raw = env.EVALS_AGENT_COMMAND;
  if (raw === undefined)
    throw new Error("EVALS_AGENT_COMMAND (JSON argv array) is required for live mode");
  const argv = JSON.parse(raw);
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) {
    throw new Error("EVALS_AGENT_COMMAND must be a non-empty JSON array of strings");
  }
  const suite = loadSuite(name);
  const cases = suite.cases.map((c) => {
    const prompt = buildPrompt(suite, c);
    const res = spawnSync(argv[0], argv.slice(1), {
      input: prompt,
      encoding: "utf8",
      env: { ...env, EVALS_MODEL: resolved },
    });
    if (res.error !== undefined || res.status !== 0) {
      return {
        id: c.id,
        pass: false,
        score: null,
        usageUnavailable: true,
        error: res.error?.message ?? `exit ${res.status}`,
      };
    }
    let output = res.stdout;
    let usage;
    try {
      const doc = JSON.parse(res.stdout);
      if (typeof doc?.output === "string") output = doc.output;
      if (doc?.usage !== null && typeof doc?.usage === "object") usage = doc.usage;
    } catch {
      /* plain-text output */
    }
    const scored = scoreOutput(output, c.rubric);
    const entry = { id: c.id, pass: scored.passed === scored.total, score: scored.score };
    if (usage === undefined) entry.usageUnavailable = true;
    else entry.usage = usage;
    return entry;
  });
  return summarize({
    suite: name,
    mode: "live",
    model: resolved,
    cases,
    pass: cases.every((c) => c.pass),
  });
}

function main(argv) {
  const opt = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const mode = opt("--mode") ?? "fixture";
  const names = argv.includes("--all")
    ? suiteNames
    : opt("--suite") !== undefined
      ? [opt("--suite")]
      : [];
  if (
    names.length === 0 ||
    !names.every((n) => suiteNames.includes(n)) ||
    !["fixture", "live"].includes(mode)
  ) {
    process.stderr.write(
      "usage: runner.mjs --mode fixture|live (--all | --suite <name>) [--model <id>] [--output <path>]\n",
    );
    return 2;
  }
  const reports = names.map((n) =>
    mode === "fixture" ? runFixtureSuite(n) : runLiveSuite(n, opt("--model"), process.env),
  );
  const document = mode === "live" ? { timestamp: new Date().toISOString(), reports } : { reports };
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const out = opt("--output");
  if (out !== undefined) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), text);
  }
  process.stdout.write(text);
  return reports.every((r) => r.pass) ? 0 : 1;
}

if (
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
