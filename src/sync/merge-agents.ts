const BEGIN = "<!-- BEGIN software-factory -->";
const END = "<!-- END software-factory -->";

export function mergeAgentsBlock(existing: string | null, blockBody: string): string {
  const block = `${BEGIN}\n\n${blockBody.trim()}\n\n${END}`;
  if (!existing || !existing.trim()) return `# Agent Guidelines\n\n${block}\n`;
  const beginIndex = existing.indexOf(BEGIN);
  const endIndex = existing.indexOf(END);
  if (beginIndex !== -1 && endIndex !== -1 && endIndex > beginIndex) {
    return `${existing.slice(0, beginIndex)}${block}${existing.slice(endIndex + END.length)}`;
  }
  return `${existing.trimEnd()}\n\n${block}\n`;
}

export function removeAgentsBlock(existing: string | null): string | null {
  if (!existing) return null;
  const beginIndex = existing.indexOf(BEGIN);
  const endIndex = existing.indexOf(END);
  if (beginIndex === -1 || endIndex === -1 || endIndex <= beginIndex) return existing;
  const removed = `${existing.slice(0, beginIndex)}${existing.slice(endIndex + END.length)}`
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!removed || removed === "# Agent Guidelines") return null;
  return `${removed}\n`;
}
