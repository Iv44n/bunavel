import type { Encoding } from './interfaces/compression-options.interface';

/** Accept-Encoding values remembered per negotiator; clients send only a handful. */
const MEMO_SIZE = 64;

/**
 * Picks the encodings a client accepts from `offered`, best first: highest q-value first,
 * then the server's order. `*` covers encodings the header doesn't name; `q=0` refuses one.
 * The legacy `x-gzip` counts as gzip. Results are memoized per header value.
 * @internal
 */
export function negotiator(offered: readonly Encoding[]): (header: string | null) => Encoding[] {
  const memo = new Map<string, Encoding[]>();

  return (header) => {
    if (header === null || header === '') return [];

    let hit = memo.get(header);

    if (hit === undefined) {
      if (memo.size >= MEMO_SIZE) memo.clear();

      memo.set(header, (hit = acceptable(header, offered)));
    }

    return hit;
  };
}

function acceptable(header: string, offered: readonly Encoding[]): Encoding[] {
  const q = new Map<string, number>();

  for (const part of header.split(',')) {
    const [rawName, ...params] = part.split(';');
    let name = rawName!.trim().toLowerCase();

    if (name === '') continue;

    if (name === 'x-gzip') name = 'gzip';

    let weight = 1;

    for (const p of params) {
      const [k, v] = p.split('=');

      if (k?.trim().toLowerCase() !== 'q') continue;

      const n = Number(v?.trim());

      weight = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
    }

    // A repeated coding keeps its highest weight.
    q.set(name, Math.max(q.get(name) ?? 0, weight));
  }

  const star = q.get('*');

  return offered
    .map((enc, rank) => ({ enc, rank, weight: q.get(enc) ?? star ?? 0 }))
    .filter((e) => e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.rank - b.rank)
    .map((e) => e.enc);
}
