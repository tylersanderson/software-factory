import { isRecord } from "./json-util.js";

export const ACCEPTANCE_CRITERIA_FENCE = "factory-acceptance-criteria";

const MAX_BLOCK_LENGTH = 20_000;
const MAX_ENTRIES = 25;
const MAX_ID_LENGTH = 64;
const MAX_CRITERION_LENGTH = 500;
const MAX_VERIFICATION_LENGTH = 100;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const COMMAND_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

export type AcceptanceCriteriaInspection =
  | { state: "absent" }
  | { state: "valid"; ids: string[] }
  | { state: "invalid"; warnings: string[] };

interface FenceMarker {
  character: "`" | "~";
  length: number;
  info: string;
}

function fenceMarker(line: string): FenceMarker | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(line);
  if (!match) return undefined;
  const marker = match[1]!;
  return {
    character: marker[0] as "`" | "~",
    length: marker.length,
    info: (match[2] ?? "").trim(),
  };
}

function closesFence(line: string, opening: FenceMarker): boolean {
  const marker = fenceMarker(line);
  return Boolean(
    marker &&
    marker.character === opening.character &&
    marker.length >= opening.length &&
    marker.info === "",
  );
}

function extractFencedBlocks(body: string): { blocks: string[]; incomplete: boolean } {
  const lines = body.split(/\r?\n/);
  const blocks: string[] = [];
  let activeFence: FenceMarker | undefined;
  let collectingFence: FenceMarker | undefined;
  let collectingLines: string[] | undefined;

  for (const line of lines) {
    if (collectingFence && collectingLines) {
      if (closesFence(line, collectingFence)) {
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

    const marker = fenceMarker(line);
    if (!marker) continue;
    if (marker.info.toLowerCase() === ACCEPTANCE_CRITERIA_FENCE) {
      collectingFence = marker;
      collectingLines = [];
    } else {
      activeFence = marker;
    }
  }

  return { blocks, incomplete: collectingFence !== undefined };
}

function validateEntries(value: unknown): { ids: string[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!Array.isArray(value)) {
    return { ids: [], warnings: ["acceptance-criteria block content must be a JSON array"] };
  }
  if (value.length === 0) {
    return { ids: [], warnings: ["acceptance-criteria block must contain at least one entry"] };
  }
  if (value.length > MAX_ENTRIES) {
    warnings.push(`acceptance-criteria block contains more than ${MAX_ENTRIES} entries`);
  }

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const position = index + 1;
    if (!isRecord(entry) || Array.isArray(entry)) {
      warnings.push(`acceptance-criteria entry ${position} must be an object`);
      continue;
    }
    const allowedKeys = new Set(["id", "criterion", "verification"]);
    if (Object.keys(entry).some((key) => !allowedKeys.has(key))) {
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
  }
  return { ids, warnings };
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
  return { state: "valid", ids: validated.ids };
}
