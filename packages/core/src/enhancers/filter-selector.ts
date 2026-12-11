import { getCatchTypes } from './catch.decorator';

/** An exception filter as selection sees it; the transport decides what `catch` takes. */
export interface SelectableFilter {
  catch(error: never, ctx: never): unknown;
}

export type FilterEntry<F extends SelectableFilter> = { filter: F; types: Function[] };

/**
 * The first filter whose @Catch() types match an error (or that catches everything), or
 * null. Filters are in priority order, most specific first.
 */
export function createFilterSelector<F extends SelectableFilter>(
  filters: F[],
): (error: unknown) => FilterEntry<F> | null {
  type Entry = FilterEntry<F>;
  // Filled with push(), so the compiler knows each entry's shape.
  const entries: Entry[] = [];

  for (const f of filters) entries.push({ filter: f, types: getCatchTypes(f.constructor) });

  // Filter selection is cached per error constructor, so instanceof runs once per error type.
  const cache = new Map<Function, Entry | null>();

  const select = (error: unknown): Entry | null => {
    if (entries.length === 0) return null;

    const ctor = typeof error === 'object' && error !== null ? error.constructor : Object;
    let hit = cache.get(ctor);

    if (hit === undefined) {
      hit =
        entries.find((e) => e.types.length === 0 || e.types.some((t) => error instanceof t)) ??
        null;
      cache.set(ctor, hit);
    }

    return hit;
  };

  return select;
}
