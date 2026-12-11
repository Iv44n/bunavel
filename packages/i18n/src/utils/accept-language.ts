/** At most this many entries of a header are read: a client can't make parsing expensive. */
const MAX_ENTRIES = 32;

/**
 * The languages of an Accept-Language header, best first: `fr-CH, fr;q=0.9, en;q=0.8, *;q=0.5`
 * gives `['fr-CH', 'fr', 'en']`. Entries with q=0, `*` and malformed ones are dropped; equal
 * weights keep the header's order.
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];

  const entries: Array<{ tag: string; q: number; i: number }> = [];
  const items = header.split(',', MAX_ENTRIES);

  for (let i = 0; i < items.length; i++) {
    const [rawTag, ...params] = items[i]!.split(';');
    const tag = rawTag!.trim();

    if (!tag || tag === '*' || !/^[A-Za-z]{1,8}(?:[-_][A-Za-z0-9]{1,8})*$/.test(tag)) continue;

    let q = 1;

    for (const param of params) {
      const [k, v] = param.split('=');

      if (k?.trim().toLowerCase() === 'q') {
        q = Number(v?.trim());

        if (!Number.isFinite(q)) q = 0;
        // q is at most 1 (RFC 9110): a larger one can't jump the queue.
        else if (q > 1) q = 1;
      }
    }

    if (q > 0) entries.push({ tag, q, i });
  }

  entries.sort((a, b) => b.q - a.q || a.i - b.i);

  return entries.map((e) => e.tag);
}
