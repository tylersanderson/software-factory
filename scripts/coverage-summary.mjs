import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "coverage/coverage-summary.json";
const summary = JSON.parse(readFileSync(file, "utf8"));
const total = summary.total;
if (!total) throw new Error("coverage summary is missing total");

const rows = [
  ["Statements", total.statements],
  ["Branches", total.branches],
  ["Functions", total.functions],
  ["Lines", total.lines],
];

console.log("## Coverage report");
console.log("");
console.log("| Metric | Covered | Total | Percent |");
console.log("| --- | ---: | ---: | ---: |");
for (const [label, value] of rows) {
  console.log(`| ${label} | ${value.covered} | ${value.total} | ${value.pct}% |`);
}
console.log("");
console.log("Coverage thresholds are enforced by vitest; see vitest.config.js for the ratchet.");
