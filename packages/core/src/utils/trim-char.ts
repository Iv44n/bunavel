/**
 * Drops every leading and/or trailing `char` from `text`. A loop instead of
 * `/^x+|x+$/`, which backtracks quadratically on long runs of `x` that are
 * followed by anything else. `char` must be a single UTF-16 code unit.
 */
export function trimChar(
  text: string,
  char: string,
  side: 'start' | 'end' | 'both' = 'both',
): string {
  if (char.length !== 1) throw new TypeError('trimChar: char must be one character');

  let start = 0;
  let end = text.length;

  if (side !== 'end') while (start < end && text[start] === char) start++;

  if (side !== 'start') while (end > start && text[end - 1] === char) end--;

  return text.slice(start, end);
}
