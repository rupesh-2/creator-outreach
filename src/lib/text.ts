/**
 * String helpers that never split a UTF-16 surrogate pair (emoji and many non-Latin characters are two code
 * units). A lone half of a pair is invalid in JSON for Postgres/PostgREST, which rejects the whole request with
 * "PGRST102: Empty or invalid json" — this is what made some AI analyses fail.
 */

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** First `max` code units of `s`, backing off one if that would cut an emoji in half. */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = max > 0 && isHigh(s.charCodeAt(max - 1)) ? max - 1 : max;
  return s.slice(0, end);
}

/** `s.slice(start, end)` that moves both ends off the middle of a surrogate pair. */
export function sliceSafe(s: string, start: number, end = s.length): string {
  let a = Math.max(0, start);
  let b = Math.min(s.length, end);
  if (a > 0 && a < s.length && isLow(s.charCodeAt(a))) a++;
  if (b > 0 && b < s.length && isHigh(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

/** Models sometimes write a line break as the two characters "\\n"; turn those into real line breaks. */
export function unescapeNewlines(s: string): string {
  return s.replace(/(?:\\r)?\\n/g, "\n");
}

/** Replace any lone surrogates (from upstream data) with U+FFFD so the text is always valid JSON. */
export function wellFormed(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}
