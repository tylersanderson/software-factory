#!/usr/bin/env node
// Zero-dependency eval runner. Fixture mode is offline and deterministic: each
// case's golden output must pass its rubric and its negative output must not.
// Live mode runs EVALS_AGENT_COMMAND (JSON argv) with the case prompt on stdin;
// scores are computed from rubrics only and usage is reported only if the agent
// supplied it.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreOutput } from "./rubrics.mjs";

export const evalsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(evalsRoot, "..");
export const suiteNames = ["factory-spec", "factory-run", "factory-review", "workflow"];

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
  return { suite: name, mode: "fixture", cases, pass: cases.every((c) => c.pass) };
}

export function runLiveSuite(name, model, env = process.env) {
  if (!approvedModels().includes(model))
    throw new Error(`model ${JSON.stringify(model)} is not in security.approvedModels`);
  const raw = env.EVALS_AGENT_COMMAND;
  if (raw === undefined)
    throw new Error("EVALS_AGENT_COMMAND (JSON argv array) is required for live mode");
  const argv = JSON.parse(raw);
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) {
    throw new Error("EVALS_AGENT_COMMAND must be a non-empty JSON array of strings");
  }
  const suite = loadSuite(name);
  const cases = suite.cases.map((c) => {
    const prompt = [`Skill: ${suite.skill}`, c.fixture.input].join("\n\n");
    const res = spawnSync(argv[0], argv.slice(1), {
      input: prompt,
      encoding: "utf8",
      env: { ...env, EVALS_MODEL: model },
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
  return { suite: name, mode: "live", model, cases, pass: cases.every((c) => c.pass) };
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
      "usage: runner.mjs --mode fixture|live (--all | --suite <name>) [--model <id>]\n",
    );
    return 2;
  }
  const reports = names.map((n) =>
    mode === "fixture" ? runFixtureSuite(n) : runLiveSuite(n, opt("--model") ?? "", process.env),
  );
  process.stdout.write(`${JSON.stringify({ reports }, null, 2)}\n`);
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
