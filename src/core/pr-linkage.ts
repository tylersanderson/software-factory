const CLOSING_REFERENCE_PATTERN = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#([1-9]\d*)\b/gi;

/**
 * Extracts same-repository closing issue numbers from PR body text. The body
 * itself is untrusted input and is never retained in the returned metadata.
 */
export function extractClosingIssueNumbers(body: string): number[] {
  const numbers: number[] = [];
  const seen = new Set<number>();
  for (const match of body.matchAll(CLOSING_REFERENCE_PATTERN)) {
    const value = Number(match[1]);
    if (!Number.isSafeInteger(value) || value < 1 || seen.has(value)) continue;
    seen.add(value);
    numbers.push(value);
  }
  return numbers;
}
