/** Runs `fn` on items with at most `limit` in flight; results in input order. */
export async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>) {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;

  const run = async () => {
    while (next < items.length) {
      const i = next++;

      out[i] = await fn(items[i]!);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));

  return out;
}
