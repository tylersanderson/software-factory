const BEGIN = "# BEGIN sfactory";
const END = "# END sfactory";
const RUNTIME_IGNORE = ".factory/runtime/";
const BLOCK = `${BEGIN}\n${RUNTIME_IGNORE}\n${END}`;

function managedBlockRange(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(BEGIN);
  const endMarker = content.indexOf(END);
  if (start === -1 || endMarker === -1 || endMarker <= start) return undefined;
  return { start, end: endMarker + END.length };
}

function withoutManagedBlock(content: string): string {
  const range = managedBlockRange(content);
  if (!range) return content;
  return `${content.slice(0, range.start)}${content.slice(range.end)}`;
}

function hasRuntimeIgnore(content: string): boolean {
  return content.split(/\r?\n/).some((line) => {
    const normalized = line.trim();
    return (
      normalized === RUNTIME_IGNORE ||
      normalized === RUNTIME_IGNORE.slice(0, -1) ||
      normalized === `/${RUNTIME_IGNORE}` ||
      normalized === `/${RUNTIME_IGNORE.slice(0, -1)}`
    );
  });
}

export function mergePrettierIgnoreBlock(existing: string | null): string {
  if (!existing || !existing.trim()) return `${BLOCK}\n`;
  const range = managedBlockRange(existing);
  const outside = withoutManagedBlock(existing);
  if (hasRuntimeIgnore(outside)) {
    if (!range) return existing;
    return `${outside.replace(/\n{3,}/g, "\n\n").trim()}\n`;
  }
  if (range) {
    return `${existing.slice(0, range.start)}${BLOCK}${existing.slice(range.end)}`;
  }
  return `${existing.trimEnd()}\n\n${BLOCK}\n`;
}

export function removePrettierIgnoreBlock(existing: string | null): string | null {
  if (!existing) return null;
  const range = managedBlockRange(existing);
  if (!range) return existing;
  const removed = `${existing.slice(0, range.start)}${existing.slice(range.end)}`
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return removed ? `${removed}\n` : null;
}
