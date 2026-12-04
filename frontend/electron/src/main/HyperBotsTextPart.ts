// Copyright (c) HyperTask by NaveDanan. All rights reserved.

/** Largest part of a long text (page source, extracted PDF text) one tool result returns, as JSON-escaped text. */
export const HYPER_BOTS_TEXT_PART_MAX = 12_000;

export interface HyperBotsTextPart {
  text: string;
  /** Where this part starts in the whole text. */
  offset: number;
  /** Where it ends (exclusive). */
  end: number;
  /** Pass as offset to read the next part; null when this part reaches the end. */
  nextOffset: number | null;
}

/**
 * One part of a long text starting at `offset`: at most `maxChars` characters once JSON-escaped, ending at a line
 * break when one is in the second half of the part, and never inside a surrogate pair. Parts read with each
 * `nextOffset` join back into the whole text.
 */
export function hyperBotsTextPart(source: string, offset: number, maxChars = HYPER_BOTS_TEXT_PART_MAX): HyperBotsTextPart {
  const start = Math.min(Math.max(0, offset), source.length);
  let end = Math.min(source.length, start + maxChars);
  // Quotes, backslashes and line breaks grow when escaped; shrink until the escaped part fits.
  for (let escaped = JSON.stringify(source.slice(start, end)).length - 2; escaped > maxChars; escaped = JSON.stringify(source.slice(start, end)).length - 2) {
    end = start + Math.max(1, Math.floor(((end - start) * maxChars) / escaped) - 1);
  }
  if (end < source.length) {
    const lineEnd = source.lastIndexOf('\n', end - 1);
    if (lineEnd >= start + Math.floor((end - start) / 2)) end = lineEnd + 1;
    else if (end - 1 > start && /[\uD800-\uDBFF]/.test(source[end - 1]!)) end -= 1;
  }
  return { text: source.slice(start, end), offset: start, end, nextOffset: end < source.length ? end : null };
}
