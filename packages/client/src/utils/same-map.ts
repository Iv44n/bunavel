/**
 * Whether two route maps say the same thing: line endings, whitespace, quote style and
 * separators aside, so a formatter or a CRLF checkout doesn't make the map look stale.
 */
export function sameMap(a: string, b: string): boolean {
  const normalize = (s: string) => s.replaceAll('"', "'").replaceAll(/[\s;,]+/g, '');

  return normalize(a) === normalize(b);
}
