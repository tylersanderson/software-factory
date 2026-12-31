import { normalizeHintPath, parseRetrievalHintsBlock } from "./acceptance-criteria.js";
import { FactoryError } from "./errors.js";
import type { FactoryConfig } from "./config.js";
import { gh, ghApiJson } from "./github-cli.js";
import { githubRepoArgs } from "./github.js";
import { runGit } from "./git.js";
import { isRecord } from "./json-util.js";
import { fetchIssueMetadata, LIFECYCLE_LABELS, type LifecycleLabel } from "./lifecycle.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { extractClosingIssueNumbers } from "./pr-linkage.js";
import { fetchPrMetadata, prMetadataPaths } from "./pr-metadata.js";
import { preferredBaseRef } from "./worktree-target.js";

export type OverlapEvidenceSource = "hint" | "branch" | "pr";
export type OverlapConfidence = "confirmed" | "likely" | "hint-only" | "derived";

export interface OverlapEvidence {
  source: OverlapEvidenceSource;
  ref?: string;
}

export interface OverlapPath {
  path: string;
  confidence: OverlapConfidence;
  derivedSurface: boolean;
  targetEvidence: OverlapEvidence[];
  otherEvidence: OverlapEvidence[];
}

export interface IssueOverlap {
  issue: number;
  title: string;
  lifecycle: LifecycleLabel;
  confidence: OverlapConfidence;
  derivedOnly: boolean;
  paths: OverlapPath[];
}

export interface IssueOverlapReport {
  advisory: true;
  target: {
    number: number;
    title: string;
    lifecycle?: LifecycleLabel;
    hints: { state: "absent" | "valid" | "invalid"; paths: string[] };
    evidence: OverlapEvidence[];
  };
  overlaps: IssueOverlap[];
  comparedIssues: number[];
  warnings: string[];
}

// Deliberate subset of LIFECYCLE_LABELS: `factory:draft` issues are not active
// work and are excluded from overlap comparison. Contract-tested by
// test/unit/lifecycle-labels-contract.test.ts.
const ACTIVE_LABELS: readonly LifecycleLabel[] = LIFECYCLE_LABELS.filter(
  (label) => label !== "factory:draft",
);
const MAX_WARNINGS = 25;
const MAX_WARNING_LENGTH = 300;
const MAX_ISSUES = 100;
const MAX_PR_PAGES = 5;
const DERIVED_PREFIXES = [
  ".factory/",
  ".agents/",
  ".devin/",
  ".claude/",
  ".cursor/",
  ".windsurf/",
  ".codex/",
  ".github/copilot-instructions.md",
  "dist/",
];
const DERIVED_FILES = new Set(["AGENTS.md", "CLAUDE.md", "package-lock.json"]);

export function isDerivedSurfacePath(filePath: string): boolean {
  return (
    DERIVED_FILES.has(filePath) || DERIVED_PREFIXES.some((prefix) => filePath.startsWith(prefix))
  );
}

type EvidenceMap = Map<string, OverlapEvidence[]>;

function addEvidence(map: EvidenceMap, filePath: string, evidence: OverlapEvidence): void {
  const list = map.get(filePath) ?? [];
  if (!list.some((item) => item.source === evidence.source && item.ref === evidence.ref)) {
    list.push(evidence);
  }
  map.set(filePath, list);
}

function issueFromBranchName(name: string): number | undefined {
  const match = /(?:^|\/)issue-([1-9]\d{0,9})(?:-|$)/.exec(name);
  return match ? Number(match[1]) : undefined;
}

function isObservedSource(list: OverlapEvidence[]): boolean {
  return list.some((item) => item.source !== "hint");
}

function classify(
  target: OverlapEvidence[],
  other: OverlapEvidence[],
  derived: boolean,
): OverlapConfidence {
  if (derived) return "derived";
  const targetObserved = isObservedSource(target);
  const otherObserved = isObservedSource(other);
  if (targetObserved && otherObserved) return "confirmed";
  if (targetObserved || otherObserved) return "likely";
  return "hint-only";
}

const CONFIDENCE_RANK: Record<OverlapConfidence, number> = {
  confirmed: 3,
  likely: 2,
  "hint-only": 1,
  derived: 0,
};

function sortEvidence(list: OverlapEvidence[]): OverlapEvidence[] {
  return [...list].sort((a, b) =>
    a.source === b.source
      ? (a.ref ?? "").localeCompare(b.ref ?? "")
      : a.source.localeCompare(b.source),
  );
}

function hintEvidence(body: string | undefined, label: string, warnings: string[]) {
  const hints = parseRetrievalHintsBlock(body);
  const map: EvidenceMap = new Map();
  if (hints.state === "valid") {
    for (const filePath of [...hints.affectedPaths, ...hints.testPaths]) {
      addEvidence(map, filePath, { source: "hint" });
    }
    for (const warning of hints.warnings) warnings.push(`${label}: ${warning}`);
  } else if (hints.state === "absent") {
    warnings.push(
      `${label}: no retrieval hints provided; overlap relies on branch/PR evidence only`,
    );
  } else {
    for (const warning of hints.warnings) warnings.push(`${label}: ${warning}`);
  }
  return { state: hints.state, map };
}

function localBranchEvidence(
  primaryRoot: string,
  config: FactoryConfig,
  issues: Set<number>,
  evidence: Map<number, EvidenceMap>,
  warnings: string[],
): void {
  const remote = config.provider.remote;
  const refs = runGit(
    primaryRoot,
    ["for-each-ref", "--format=%(refname:short)", "refs/heads", `refs/remotes/${remote}`],
    { allowFailure: true },
  );
  if (!refs.ok) {
    warnings.push("local branch evidence unavailable");
    return;
  }
  const base = preferredBaseRef(primaryRoot, config);
  for (const ref of refs.stdout.split("\n").map((line) => line.trim())) {
    if (!ref || ref === base || ref.endsWith("/HEAD")) continue;
    const issue = issueFromBranchName(
      ref.startsWith(`${remote}/`) ? ref.slice(remote.length + 1) : ref,
    );
    if (issue === undefined || !issues.has(issue)) continue;
    const diff = runGit(primaryRoot, ["diff", "--name-only", "-z", `${base}...${ref}`, "--"], {
      allowFailure: true,
    });
    if (!diff.ok) {
      warnings.push(`branch evidence unavailable for issue #${issue}`);
      continue;
    }
    const map = evidence.get(issue) ?? (new Map() as EvidenceMap);
    for (const raw of diff.stdout.split("\0")) {
      const filePath = normalizeHintPath(raw);
      if (filePath) addEvidence(map, filePath, { source: "branch", ref });
    }
    evidence.set(issue, map);
  }
}

function prEvidence(
  primaryRoot: string,
  config: FactoryConfig,
  issues: Set<number>,
  evidence: Map<number, EvidenceMap>,
  warnings: string[],
): void {
  const remote = config.provider.remote;
  const linked: { number: number; issue: number }[] = [];
  try {
    for (let page = 1; page <= MAX_PR_PAGES; page++) {
      const raw = ghApiJson(
        primaryRoot,
        remote,
        `pulls?state=open&per_page=100&page=${page}`,
        "open pull requests",
      );
      if (!Array.isArray(raw)) throw new FactoryError("GITHUB_API_ERROR", "invalid PR list");
      for (const item of raw) {
        if (!isRecord(item) || typeof item.number !== "number") continue;
        const head = isRecord(item.head) ? item.head : {};
        const numbers = new Set(
          extractClosingIssueNumbers(typeof item.body === "string" ? item.body : ""),
        );
        const branchIssue =
          typeof head.ref === "string" ? issueFromBranchName(head.ref) : undefined;
        if (branchIssue !== undefined) numbers.add(branchIssue);
        for (const issue of numbers) {
          if (issues.has(issue)) linked.push({ number: item.number, issue });
        }
      }
      if (raw.length < 100) break;
      if (page === MAX_PR_PAGES) warnings.push("open pull request list truncated");
    }
  } catch {
    warnings.push("pull request evidence unavailable");
    return;
  }
  for (const { number, issue } of linked) {
    try {
      const metadata = fetchPrMetadata(primaryRoot, number, remote);
      if (metadata.filesIncomplete) warnings.push(`PR #${number} changed-file list is incomplete`);
      const map = evidence.get(issue) ?? (new Map() as EvidenceMap);
      for (const raw of prMetadataPaths(metadata)) {
        const filePath = normalizeHintPath(raw);
        if (filePath) addEvidence(map, filePath, { source: "pr", ref: `PR #${number}` });
      }
      evidence.set(issue, map);
    } catch {
      warnings.push(`PR #${number} file evidence unavailable`);
    }
  }
}

function listActiveIssues(
  primaryRoot: string,
  config: FactoryConfig,
): { number: number; title: string; body?: string; lifecycle: LifecycleLabel }[] {
  const search = `label:${ACTIVE_LABELS.map((label) => `"${label}"`).join(",")} sort:created-desc`;
  const result = gh(
    [
      "issue",
      "list",
      "--json",
      "number,title,state,labels,body",
      "--limit",
      String(MAX_ISSUES),
      ...githubRepoArgs(primaryRoot, config.provider.remote),
      "--search",
      search,
    ],
    primaryRoot,
    { allowFailure: true },
  );
  if (!result.ok) {
    throw new FactoryError(
      "GITHUB_API_ERROR",
      `unable to list issues: ${sanitizeProcessOutput(result.stderr.trim() || result.stdout.trim())}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
    if (!Array.isArray(parsed)) throw new TypeError("not an array");
  } catch {
    throw new FactoryError("GITHUB_API_ERROR", "unable to parse `gh issue list` output");
  }
  const rows: { number: number; title: string; body?: string; lifecycle: LifecycleLabel }[] = [];
  for (const item of parsed as unknown[]) {
    if (!isRecord(item) || typeof item.number !== "number") continue;
    const names = Array.isArray(item.labels)
      ? item.labels.flatMap((label) =>
          isRecord(label) && typeof label.name === "string" ? [label.name] : [],
        )
      : [];
    const lifecycle = ACTIVE_LABELS.find((label) => names.includes(label));
    if (!lifecycle) continue;
    rows.push({
      number: item.number,
      title: typeof item.title === "string" ? item.title : "",
      ...(typeof item.body === "string" ? { body: item.body } : {}),
      lifecycle,
    });
  }
  return rows;
}

export function buildIssueOverlapReport(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
): IssueOverlapReport {
  const warnings: string[] = [];
  const target = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const others = listActiveIssues(primaryRoot, config).filter(
    (issue) => issue.number !== issueNumber,
  );
  const numbers = new Set<number>([issueNumber, ...others.map((issue) => issue.number)]);

  const observed = new Map<number, EvidenceMap>();
  localBranchEvidence(primaryRoot, config, numbers, observed, warnings);
  prEvidence(primaryRoot, config, numbers, observed, warnings);

  const merge = (hints: EvidenceMap, issue: number): EvidenceMap => {
    const merged: EvidenceMap = new Map();
    for (const [filePath, list] of hints)
      for (const item of list) addEvidence(merged, filePath, item);
    for (const [filePath, list] of observed.get(issue) ?? [])
      for (const item of list) addEvidence(merged, filePath, item);
    return merged;
  };

  const targetHints = hintEvidence(target.body, `issue #${issueNumber}`, warnings);
  const targetMap = merge(targetHints.map, issueNumber);
  const targetLifecycle = target.labels.find((label): label is LifecycleLabel =>
    (LIFECYCLE_LABELS as readonly string[]).includes(label),
  );

  const overlaps: IssueOverlap[] = [];
  for (const other of others) {
    const otherHints = hintEvidence(other.body, `issue #${other.number}`, warnings);
    const otherMap = merge(otherHints.map, other.number);
    const paths: OverlapPath[] = [];
    for (const [filePath, targetList] of targetMap) {
      const otherList = otherMap.get(filePath);
      if (!otherList) continue;
      const derivedSurface = isDerivedSurfacePath(filePath);
      paths.push({
        path: filePath,
        confidence: classify(targetList, otherList, derivedSurface),
        derivedSurface,
        targetEvidence: sortEvidence(targetList),
        otherEvidence: sortEvidence(otherList),
      });
    }
    if (paths.length === 0) continue;
    paths.sort((a, b) => a.path.localeCompare(b.path));
    const best = paths.reduce<OverlapConfidence>(
      (acc, item) =>
        CONFIDENCE_RANK[item.confidence] > CONFIDENCE_RANK[acc] ? item.confidence : acc,
      "derived",
    );
    overlaps.push({
      issue: other.number,
      title: other.title,
      lifecycle: other.lifecycle,
      confidence: best,
      derivedOnly: paths.every((item) => item.derivedSurface),
      paths,
    });
  }
  overlaps.sort(
    (a, b) => CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] || a.issue - b.issue,
  );

  const bounded = [...new Set(warnings)]
    .slice(0, MAX_WARNINGS)
    .map((warning) => sanitizeProcessOutput(warning, MAX_WARNING_LENGTH));
  return {
    advisory: true,
    target: {
      number: issueNumber,
      title: target.title,
      ...(targetLifecycle ? { lifecycle: targetLifecycle } : {}),
      hints: { state: targetHints.state, paths: [...targetHints.map.keys()].sort() },
      evidence: sortEvidence(
        [...targetMap.values()]
          .flat()
          .filter(
            (item, index, all) =>
              all.findIndex((other) => other.source === item.source && other.ref === item.ref) ===
              index,
          ),
      ),
    },
    overlaps,
    comparedIssues: others.map((issue) => issue.number).sort((a, b) => a - b),
    warnings: bounded,
  };
}
