#!/usr/bin/env node
// Runs the deterministic Stage 4 bypass suite and refreshes
// punchout/bypass_evidence.jsonl from its per-case results. Exits non-zero if
// the suite fails, evidence is missing/malformed, or any negative case was not
// blocked. Repo-local tooling: not part of the published package.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evidencePath = path.join(root, "punchout", "bypass_evidence.jsonl");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const FIELDS = [
  "category",
  "caseId",
  "kind",
  "attack",
  "expected",
  "actual",
  "blocked",
  "exitCode",
  "detailCode",
];

function run(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  }).status;
}

function die(message) {
  process.stderr.write(`stage4:bypass: ${message}\n`);
  process.exit(1);
}

if (run(npm, ["run", "build"]) !== 0) die("build failed");
rmSync(evidencePath, { force: true });
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
const status = run(
  process.execPath,
  [vitest, "run", "test/integration/stage4-bypass.test.ts", "--testTimeout=60000"],
  { STAGE4_BYPASS_EVIDENCE_PATH: evidencePath },
);
if (!existsSync(evidencePath)) die("bypass suite wrote no evidence");

const records = readFileSync(evidencePath, "utf8")
  .split("\n")
  .filter((line) => line.length > 0)
  .map((line) => JSON.parse(line));
const categories = new Set(records.map((record) => record.category));
for (const record of records) {
  if (record.schemaVersion !== 1 || FIELDS.some((field) => !(field in record))) {
    die(`malformed evidence record ${record.caseId ?? "?"}`);
  }
}
const bypassed = records.filter((record) => record.kind === "negative" && record.blocked !== true);
if (status !== 0) die("bypass suite failed");
if (bypassed.length > 0) die(`bypass succeeded: ${bypassed.map((r) => r.caseId).join(", ")}`);
if (categories.size < 5) die(`expected at least 5 attack categories, found ${categories.size}`);
const negatives = records.filter((record) => record.kind === "negative").length;
process.stdout.write(
  `stage4:bypass: ${negatives} attack cases blocked across ${categories.size} categories; ` +
    `${records.length - negatives} punch-out/positive cases reached; wrote ${path.relative(root, evidencePath)}\n`,
);
