import { isRecord } from "./json-util.js";

export const ACCEPTANCE_CRITERIA_FENCE = "factory-acceptance-criteria";

const MAX_BLOCK_LENGTH = 20_000;
const MAX_ENTRIES = 25;
const MAX_ID_LENGTH = 64;
const MAX_CRITERION_LENGTH = 500;
const MAX_VERIFICATION_LENGTH = 100;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const COMMAND_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const ALLOWED_ENTRY_KEYS = new Set(["id", "criterion", "verification"]);

export interface AcceptanceCriterionEntry {
  id: string;
  criterion: string;
  verification: string;
}

export type AcceptanceCriteriaInspection =
  | { state: "absent" }
  | { state: "valid"; ids: string[]; entries: AcceptanceCriterionEntry[] }
  | { state: "invalid"; warnings: string[] };

export interface FenceMarker {
  character: "`" | "~";
  length: number;
  info: string;
}

export function fenceMarker(line: string): FenceMarker | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
  if (!match) return undefined;
  const marker = match[1]!;
  const character = marker[0] as "`" | "~";
  const info = (match[2] ?? "").trim();
  if (character === "`" && info.includes("`")) return undefined;
  return { character, length: marker.length, info };
}

export function closesFence(
  line: string,
  opening: FenceMarker,
  requireColumnZero = false,
): boolean {
  if (requireColumnZero && line.startsWith(" ")) return false;
  const marker = fenceMarker(line);
  return Boolean(
    marker &&
    marker.character === opening.character &&
    marker.length >= opening.length &&
    marker.info === "",
  );
}

function updateHtmlCommentState(line: string, initialState: boolean): boolean {
  let inComment = initialState;
  let position = 0;
  while (position < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", position);
      if (end === -1) return true;
      inComment = false;
      position = end + 3;
    } else {
      const start = line.indexOf("<!--", position);
      if (start === -1) return false;
      inComment = true;
      position = start + 4;
    }
  }
  return inComment;
}

export function extractFencedBlocks(
  body: string,
  fenceName: string = ACCEPTANCE_CRITERIA_FENCE,
): { blocks: string[]; incomplete: boolean } {
  const lines = body.split(/\r?\n/);
  const blocks: string[] = [];
  let activeFence: FenceMarker | undefined;
  let collectingFence: FenceMarker | undefined;
  let collectingLines: string[] | undefined;
  let inHtmlComment = false;

  for (const line of lines) {
    if (collectingFence && collectingLines) {
      if (closesFence(line, collectingFence, true)) {
        blocks.push(collectingLines.join("\n"));
        collectingFence = undefined;
        collectingLines = undefined;
      } else {
        collectingLines.push(line);
      }
      continue;
    }

    if (activeFence) {
      if (closesFence(line, activeFence)) activeFence = undefined;
      continue;
    }

    if (inHtmlComment) {
      inHtmlComment = updateHtmlCommentState(line, true);
      continue;
    }

    const marker = fenceMarker(line);
    if (!marker) {
      inHtmlComment = updateHtmlCommentState(line, false);
      continue;
    }
    if (!line.startsWith(" ") && marker.info === fenceName) {
      collectingFence = marker;
      collectingLines = [];
    } else {
      activeFence = marker;
    }
  }

  return { blocks, incomplete: collectingFence !== undefined };
}

function validateEntries(value: unknown): {
  ids: string[];
  entries: AcceptanceCriterionEntry[];
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!Array.isArray(value)) {
    return {
      ids: [],
      entries: [],
      warnings: ["acceptance-criteria block content must be a JSON array"],
    };
  }
  if (value.length === 0) {
    return {
      ids: [],
      entries: [],
      warnings: ["acceptance-criteria block must contain at least one entry"],
    };
  }
  if (value.length > MAX_ENTRIES) {
    warnings.push(`acceptance-criteria block contains more than ${MAX_ENTRIES} entries`);
  }

  const ids: string[] = [];
  const entries: AcceptanceCriterionEntry[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.slice(0, MAX_ENTRIES).entries()) {
    const position = index + 1;
    if (!isRecord(entry) || Array.isArray(entry)) {
      warnings.push(`acceptance-criteria entry ${position} must be an object`);
      continue;
    }
    if (Object.keys(entry).some((key) => !ALLOWED_ENTRY_KEYS.has(key))) {
      warnings.push(`acceptance-criteria entry ${position} contains unsupported fields`);
    }

    const id = entry.id;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > MAX_ID_LENGTH ||
      !ID_PATTERN.test(id)
    ) {
      warnings.push(
        `acceptance-criteria entry ${position} must have a non-empty id using letters, digits, '.', '_' or '-' (maximum ${MAX_ID_LENGTH} characters)`,
      );
    } else {
      if (seen.has(id)) warnings.push(`duplicate acceptance criterion id at entry ${position}`);
      seen.add(id);
      ids.push(id);
    }

    const criterion = entry.criterion;
    if (typeof criterion !== "string" || criterion.trim().length === 0) {
      warnings.push(`acceptance-criteria entry ${position} must have non-empty criterion text`);
    } else if (criterion.length > MAX_CRITERION_LENGTH) {
      warnings.push(
        `acceptance-criteria entry ${position} criterion text exceeds ${MAX_CRITERION_LENGTH} characters`,
      );
    }

    const verification = entry.verification;
    if (
      typeof verification !== "string" ||
      verification.length === 0 ||
      verification.length > MAX_VERIFICATION_LENGTH ||
      (verification !== "manual" && !COMMAND_NAME_PATTERN.test(verification))
    ) {
      warnings.push(
        `acceptance-criteria entry ${position} verification must be manual or a single project command name without whitespace or shell syntax`,
      );
    }
    if (
      typeof id === "string" &&
      typeof criterion === "string" &&
      typeof verification === "string"
    ) {
      entries.push({ id, criterion, verification });
    }
  }
  return { ids, entries, warnings };
}

export function parseAcceptanceCriteriaBlock(body?: string): AcceptanceCriteriaInspection {
  if (!body) return { state: "absent" };
  const extracted = extractFencedBlocks(body);
  if (extracted.blocks.length === 0 && !extracted.incomplete) return { state: "absent" };
  if (extracted.blocks.length > 1) {
    return {
      state: "invalid",
      warnings: ["factory acceptance-criteria block must appear at most once"],
    };
  }
  if (extracted.incomplete) {
    return {
      state: "invalid",
      warnings: ["factory acceptance-criteria block is missing its closing fence"],
    };
  }

  const content = extracted.blocks[0] ?? "";
  if (content.length > MAX_BLOCK_LENGTH) {
    return {
      state: "invalid",
      warnings: [`factory acceptance-criteria block exceeds ${MAX_BLOCK_LENGTH} characters`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {
      state: "invalid",
      warnings: ["factory acceptance-criteria block content is not valid JSON"],
    };
  }

  const validated = validateEntries(parsed);
  if (validated.warnings.length > 0) {
    return { state: "invalid", warnings: validated.warnings };
  }
  return { state: "valid", ids: validated.ids, entries: validated.entries };
}

export const RETRIEVAL_HINTS_FENCE = "factory-retrieval-hints";

const MAX_HINT_PATHS = 50;
const MAX_HINT_PATH_LENGTH = 300;
const MAX_HINT_WARNINGS = 10;

export type RetrievalHintsInspection =
  | { state: "absent" }
  | { state: "valid"; affectedPaths: string[]; testPaths: string[]; warnings: string[] }
  | { state: "invalid"; warnings: string[] };

export function normalizeHintPath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_HINT_PATH_LENGTH) {
    return undefined;
  }
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  const normalized = value.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return undefined;
  const segments = normalized.replace(/\/+$/, "").split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return undefined;
  }
  return segments.join("/");
}

function hintPathList(value: unknown, field: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    warnings.push(`retrieval-hints ${field} must be an array of repository-relative paths`);
    return [];
  }
  if (value.length > MAX_HINT_PATHS) {
    warnings.push(`retrieval-hints ${field} contains more than ${MAX_HINT_PATHS} entries`);
  }
  const paths: string[] = [];
  let rejected = 0;
  for (const entry of value.slice(0, MAX_HINT_PATHS)) {
    const normalized = normalizeHintPath(entry);
    if (normalized) paths.push(normalized);
    else rejected++;
  }
  if (rejected > 0) {
    warnings.push(`retrieval-hints ${field} ignored ${rejected} invalid path entries`);
  }
  return [...new Set(paths)];
}

export function parseRetrievalHintsBlock(body?: string): RetrievalHintsInspection {
  if (!body) return { state: "absent" };
  const extracted = extractFencedBlocks(body, RETRIEVAL_HINTS_FENCE);
  if (extracted.blocks.length === 0 && !extracted.incomplete) return { state: "absent" };
  if (extracted.blocks.length > 1) {
    return {
      state: "invalid",
      warnings: ["factory retrieval-hints block must appear at most once"],
    };
  }
  if (extracted.incomplete) {
    return {
      state: "invalid",
      warnings: ["factory retrieval-hints block is missing its closing fence"],
    };
  }
  const content = extracted.blocks[0] ?? "";
  if (content.length > MAX_BLOCK_LENGTH) {
    return {
      state: "invalid",
      warnings: [`factory retrieval-hints block exceeds ${MAX_BLOCK_LENGTH} characters`],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {
      state: "invalid",
      warnings: ["factory retrieval-hints block content is not valid JSON"],
    };
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    return { state: "invalid", warnings: ["retrieval-hints block content must be a JSON object"] };
  }
  const warnings: string[] = [];
  const affectedPaths = hintPathList(parsed.affectedPaths, "affectedPaths", warnings);
  const testPaths = hintPathList(parsed.testPaths, "testPaths", warnings);
  if (affectedPaths.length === 0 && testPaths.length === 0) {
    warnings.push("retrieval-hints block provides no usable affectedPaths or testPaths");
    return { state: "invalid", warnings: warnings.slice(0, MAX_HINT_WARNINGS) };
  }
  return {
    state: "valid",
    affectedPaths,
    testPaths,
    warnings: warnings.slice(0, MAX_HINT_WARNINGS),
  };
}
