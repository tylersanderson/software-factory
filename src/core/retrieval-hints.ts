import {
  normalizeHintPath,
  RETRIEVAL_HINTS_FENCE,
  extractFencedBlocks,
} from "./acceptance-criteria.js";
import { isRecord } from "./json-util.js";

const MAX_BLOCK_LENGTH = 20_000;
export const RETRIEVAL_HINTS_MAX_PATHS = 12;
export const RETRIEVAL_HINTS_MAX_PATH_LENGTH = 200;
export const RETRIEVAL_HINTS_MAX_CONTEXT_FILES = { min: 1, max: 20 } as const;
export const RETRIEVAL_HINTS_MAX_CONTEXT_TOKENS = { min: 1_000, max: 30_000 } as const;
const MAX_FINDINGS = 20;

export type RetrievalHintsContractInspection =
  { state: "absent" } | { state: "valid" } | { state: "invalid"; findings: string[] };

function hintPathField(value: unknown, field: string, findings: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    findings.push(`retrieval-hints ${field} must be an array of repository-relative paths`);
    return;
  }
  if (value.length > RETRIEVAL_HINTS_MAX_PATHS) {
    findings.push(
      `retrieval-hints ${field} contains more than ${RETRIEVAL_HINTS_MAX_PATHS} entries`,
    );
  }
  for (const entry of value.slice(0, RETRIEVAL_HINTS_MAX_PATHS)) {
    if (typeof entry !== "string") {
      findings.push(`retrieval-hints ${field} entries must be strings`);
      continue;
    }
    if (entry.length > RETRIEVAL_HINTS_MAX_PATH_LENGTH) {
      findings.push(
        `retrieval-hints ${field} path exceeds ${RETRIEVAL_HINTS_MAX_PATH_LENGTH} characters`,
      );
      continue;
    }
    if (!normalizeHintPath(entry)) {
      findings.push(`retrieval-hints ${field} contains an invalid repository-relative path`);
    }
  }
}

function hintBudgetField(
  value: unknown,
  field: string,
  bounds: { min: number; max: number },
  findings: string[],
): void {
  if (value === undefined) return;
  if (
    !Number.isInteger(value) ||
    (value as number) < bounds.min ||
    (value as number) > bounds.max
  ) {
    findings.push(
      `retrieval-hints ${field} must be an integer between ${bounds.min} and ${bounds.max}`,
    );
  }
}

/**
 * Advisory spec-contract validation for `factory-retrieval-hints` blocks.
 * Enforces the documented bounds (at most one block, path list and context
 * budget limits) and reports findings; it never blocks readiness. The lenient
 * consumer parser in acceptance-criteria.ts remains the overlap/hint-extraction
 * path; this validator exists so `issue spec-check` and `issue mark-ready` can
 * surface contract violations to reviewers.
 */
export function inspectRetrievalHintsContract(body?: string): RetrievalHintsContractInspection {
  if (!body) return { state: "absent" };
  const extracted = extractFencedBlocks(body, RETRIEVAL_HINTS_FENCE);
  if (extracted.blocks.length === 0 && !extracted.incomplete) return { state: "absent" };
  if (extracted.blocks.length > 1) {
    return {
      state: "invalid",
      findings: ["factory retrieval-hints block must appear at most once"],
    };
  }
  if (extracted.incomplete) {
    return {
      state: "invalid",
      findings: ["factory retrieval-hints block is missing its closing fence"],
    };
  }
  const content = extracted.blocks[0] ?? "";
  if (content.length > MAX_BLOCK_LENGTH) {
    return {
      state: "invalid",
      findings: [`factory retrieval-hints block exceeds ${MAX_BLOCK_LENGTH} characters`],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {
      state: "invalid",
      findings: ["factory retrieval-hints block content is not valid JSON"],
    };
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    return { state: "invalid", findings: ["retrieval-hints block content must be a JSON object"] };
  }
  const findings: string[] = [];
  const allowedKeys = new Set([
    "affectedPaths",
    "testPaths",
    "maxContextFiles",
    "maxContextTokens",
  ]);
  if (Object.keys(parsed).some((key) => !allowedKeys.has(key))) {
    findings.push("retrieval-hints block contains unsupported fields");
  }
  hintPathField(parsed.affectedPaths, "affectedPaths", findings);
  hintPathField(parsed.testPaths, "testPaths", findings);
  hintBudgetField(
    parsed.maxContextFiles,
    "maxContextFiles",
    RETRIEVAL_HINTS_MAX_CONTEXT_FILES,
    findings,
  );
  hintBudgetField(
    parsed.maxContextTokens,
    "maxContextTokens",
    RETRIEVAL_HINTS_MAX_CONTEXT_TOKENS,
    findings,
  );
  if (findings.length > 0) {
    return { state: "invalid", findings: findings.slice(0, MAX_FINDINGS) };
  }
  return { state: "valid" };
}
