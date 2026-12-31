import {
  closesFence,
  fenceMarker,
  parseAcceptanceCriteriaBlock,
  type FenceMarker,
} from "./acceptance-criteria.js";
import { inspectRetrievalHintsContract } from "./retrieval-hints.js";

export const SPEC_BODY_MAX_CHARS = 12_000;
export const SPEC_MAX_ACCEPTANCE_CRITERIA = 7;

const REQUIRED_SECTIONS = [
  "goal",
  "acceptance criteria",
  "affected areas",
  "out of scope",
  "verification",
  "risk",
] as const;

const MAX_FINDINGS = 40;

export interface SpecCheckFinding {
  code:
    | "missing-section"
    | "body-too-long"
    | "too-many-acceptance-criteria"
    | "invalid-acceptance-criteria"
    | "invalid-retrieval-hints";
  message: string;
}

export interface SpecCheckResult {
  ok: boolean;
  findings: SpecCheckFinding[];
}

function sectionRanges(body: string): Map<string, { start: number; end: number }> {
  const headings: { name: string; start: number }[] = [];
  const lines = body.split(/\r?\n/);
  let offset = 0;
  let activeFence: FenceMarker | undefined;
  for (const line of lines) {
    if (activeFence) {
      if (closesFence(line, activeFence)) activeFence = undefined;
    } else {
      const marker = fenceMarker(line);
      if (marker) activeFence = marker;
      else {
        const match = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/.exec(line);
        if (match) {
          headings.push({ name: match[1]!.trim().toLowerCase(), start: offset });
        }
      }
    }
    offset += line.length + 1;
  }
  const ranges = new Map<string, { start: number; end: number }>();
  for (const [index, heading] of headings.entries()) {
    const end = index + 1 < headings.length ? headings[index + 1]!.start : body.length;
    const existing = ranges.get(heading.name);
    if (existing) existing.end = end;
    else ranges.set(heading.name, { start: heading.start, end });
  }
  return ranges;
}

function countProseCriteria(section: string): number {
  return section.split(/\r?\n/).filter((line) => /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+\S/.test(line))
    .length;
}

/**
 * Read-only advisory lint for the factory specification contract. Findings
 * describe contract gaps for human review; they never mutate issue state and
 * never change lifecycle eligibility.
 */
export function checkIssueSpec(body?: string): SpecCheckResult {
  const findings: SpecCheckFinding[] = [];
  const text = body ?? "";
  if (text.length >= SPEC_BODY_MAX_CHARS) {
    findings.push({
      code: "body-too-long",
      message: `issue body is ${text.length} characters; the specification budget is ${SPEC_BODY_MAX_CHARS}`,
    });
  }
  const sections = sectionRanges(text);
  for (const required of REQUIRED_SECTIONS) {
    if (!sections.has(required)) {
      findings.push({
        code: "missing-section",
        message: `specification is missing a '${required}' section`,
      });
    }
  }
  const criteria = parseAcceptanceCriteriaBlock(text);
  if (criteria.state === "invalid") {
    for (const warning of criteria.warnings) {
      findings.push({ code: "invalid-acceptance-criteria", message: warning });
    }
  }
  const criterionCount =
    criteria.state === "valid"
      ? criteria.entries.length
      : sections.has("acceptance criteria")
        ? countProseCriteria(
            text.slice(
              sections.get("acceptance criteria")!.start,
              sections.get("acceptance criteria")!.end,
            ),
          )
        : 0;
  if (criterionCount > SPEC_MAX_ACCEPTANCE_CRITERIA) {
    findings.push({
      code: "too-many-acceptance-criteria",
      message: `specification lists ${criterionCount} acceptance criteria; the budget is ${SPEC_MAX_ACCEPTANCE_CRITERIA} — split the work`,
    });
  }
  const hints = inspectRetrievalHintsContract(text);
  if (hints.state === "invalid") {
    for (const finding of hints.findings) {
      findings.push({ code: "invalid-retrieval-hints", message: finding });
    }
  }
  return { ok: findings.length === 0, findings: findings.slice(0, MAX_FINDINGS) };
}
