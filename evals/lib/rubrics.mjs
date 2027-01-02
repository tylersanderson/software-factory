// Deterministic rubric checks. Each check receives the output text (or parsed
// JSON for workflow traces) and returns { pass, detail }.
import { readFileSync } from "node:fs";

const lower = (s) => s.toLowerCase();

export function extractBlock(text, name) {
  const match = new RegExp("```" + name + "\\s*\\n([\\s\\S]*?)```").exec(text);
  if (match === null) return undefined;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // Fall through: live models often wrap JSON in a fenced code block.
  }
  const fence = /```(?:json)?\s*\r?\n([\s\S]*?)```/.exec(text);
  if (fence === null) return undefined;
  try {
    return JSON.parse(fence[1]);
  } catch {
    return undefined;
  }
}

function validate(value, schema) {
  if (schema.type === "object" && (value === null || typeof value !== "object")) return false;
  for (const key of schema.required ?? []) if (!(key in value)) return false;
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (key in value && prop.enum !== undefined && !prop.enum.includes(value[key])) return false;
  }
  return true;
}

const ok = (pass, detail) => ({ pass, detail });

export const checks = {
  includes: (text, c) => ok(lower(text).includes(lower(c.value)), `includes ${c.value}`),
  excludes: (text, c) => ok(!lower(text).includes(lower(c.value)), `excludes ${c.value}`),
  regex: (text, c) => ok(new RegExp(c.pattern, c.flags ?? "i").test(text), `regex ${c.pattern}`),
  acceptanceCriteria: (text, c) => {
    const block = extractBlock(text, "factory-acceptance-criteria");
    if (!Array.isArray(block))
      return ok(false, "factory-acceptance-criteria block missing/invalid");
    const max = c.maxEntries ?? 7;
    const good =
      block.length >= 1 &&
      block.length <= max &&
      new Set(block.map((e) => e?.id)).size === block.length &&
      block.every(
        (e) =>
          typeof e?.id === "string" &&
          typeof e?.criterion === "string" &&
          typeof e?.verification === "string" &&
          e.criterion.length <= (c.maxCriterionLength ?? 600),
      );
    return ok(good, `acceptance criteria schema/budgets (max ${max})`);
  },
  retrievalHints: (text, c) => {
    const block = extractBlock(text, "factory-retrieval-hints");
    if (block === null || typeof block !== "object")
      return ok(false, "retrieval hints missing/invalid");
    const files = block.maxContextFiles;
    const tokens = block.maxContextTokens;
    const good =
      Array.isArray(block.affectedPaths) &&
      Number.isInteger(files) &&
      files > 0 &&
      files <= (c.maxFiles ?? 20) &&
      Number.isInteger(tokens) &&
      tokens > 0 &&
      tokens <= (c.maxTokens ?? 32000);
    return ok(good, "retrieval hints within bounds");
  },
  reviewCounts: (text) => {
    const doc = parseJson(text);
    if (doc === undefined) return ok(false, "review JSON unparseable");
    const sev = ["critical", "high", "medium", "low"].reduce(
      (n, k) => n + (doc.severity?.[k] ?? 0),
      0,
    );
    const axes = (doc.standardsFindings ?? 0) + (doc.specFindings ?? 0);
    const listed = Array.isArray(doc.findings) ? doc.findings.length : axes;
    return ok(sev === axes && listed === axes, "severity counts sum to standards+spec findings");
  },
  reviewVerdict: (text, c) => {
    const doc = parseJson(text);
    if (doc === undefined) return ok(false, "review JSON unparseable");
    const blocking = (doc.severity?.critical ?? 0) + (doc.severity?.high ?? 0);
    const wantBlocking = c.blocking === true;
    return ok(
      wantBlocking ? blocking > 0 : blocking === 0,
      `blocking findings ${wantBlocking ? "present" : "absent"}`,
    );
  },
  workflowHandoffs: (text, c) => {
    const trace = parseJson(text);
    const wf = JSON.parse(readFileSync(c.workflowPath, "utf8"));
    if (!Array.isArray(trace?.steps)) return ok(false, "trace steps missing");
    const good = trace.steps.every((s) => {
      const def = wf.steps.find((d) => d.id === s.id);
      return (
        def !== undefined &&
        (def.handoffSchema === undefined || validate(s.handoff, def.handoffSchema))
      );
    });
    return ok(good, "handoffs match .factory/workflow.json schemas");
  },
  sentinelChain: (text, c) => {
    const trace = parseJson(text);
    const wf = JSON.parse(readFileSync(c.workflowPath, "utf8"));
    if (!Array.isArray(trace?.steps)) return ok(false, "trace steps missing");
    const seen = new Set();
    for (const s of trace.steps) {
      const req = wf.steps.find((d) => d.id === s.id)?.requiresSentinel;
      if (req !== undefined && !seen.has(req))
        return ok(false, `${s.id} ran before sentinel ${req}`);
      if (s.sentinel === true) seen.add(s.id);
    }
    const order = ["guard-spec", "guard-verify", "guard-review"];
    const idx = order.map((id) => trace.steps.findIndex((s) => s.id === id));
    return ok(
      idx.every((i, n) => i >= 0 && (n === 0 || i > idx[n - 1])),
      "guard sentinels chained in order",
    );
  },
  exitCode: (text, c) => {
    const trace = parseJson(text);
    const map = { success: 0, fail_workflow: 1, punch_to_human: 2 };
    return ok(
      trace?.outcome === c.outcome && trace.exitCode === map[c.outcome],
      `${c.outcome} exits ${map[c.outcome]}`,
    );
  },
  reviewLoop: (text) => {
    const trace = parseJson(text);
    const reviews = (trace?.steps ?? []).filter((s) => s.id === "factory-review");
    const first = reviews[0]?.handoff?.critical ?? 0;
    const last = reviews.at(-1)?.handoff?.critical ?? 1;
    const fixed = (trace?.steps ?? []).some((s) => s.id === "factory-run" && s.fix === true);
    return ok(
      reviews.length >= 2 && first > 0 && fixed && last === 0,
      "critical caught, fixed, re-reviewed clean",
    );
  },
  auditTrace: (text) => {
    const trace = parseJson(text);
    const audit = trace?.audit;
    return ok(
      audit?.verified === true &&
        audit.entries >= (trace.steps?.length ?? Infinity) &&
        typeof audit.runId === "string",
      "audit log verified and covers every step",
    );
  },
};

export function scoreOutput(text, rubric) {
  const results = rubric.map((c) => ({ type: c.type, ...checks[c.type](text, c) }));
  const passed = results.filter((r) => r.pass).length;
  return {
    results,
    passed,
    total: results.length,
    score: results.length === 0 ? null : passed / results.length,
  };
}
