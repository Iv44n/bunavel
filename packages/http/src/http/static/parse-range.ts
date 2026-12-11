/**
 * A single byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) for a file of `size` bytes:
 * `[start, end]` inclusive, `'unsatisfiable'` (416), or undefined to serve the whole file
 * (no header, a syntax error, or several ranges, which RFC 9110 lets a server ignore).
 * @internal
 */
export function parseRange(
  header: string | null,
  size: number,
): [number, number] | 'unsatisfiable' | undefined {
  if (header === null) return undefined;

  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());

  if (!m || (m[1] === '' && m[2] === '')) return undefined;

  if (m[1] === '') {
    const suffix = Number(m[2]);

    if (suffix === 0 || size === 0) return 'unsatisfiable';

    return [Math.max(0, size - suffix), size - 1];
  }

  const start = Number(m[1]);

  if (m[2] !== '' && Number(m[2]) < start) return undefined; // invalid: ignore the header

  if (start >= size) return 'unsatisfiable';

  return [start, m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)];
}
