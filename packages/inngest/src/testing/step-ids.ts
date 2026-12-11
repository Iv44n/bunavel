export function stepId(arg: unknown): string {
  if (typeof arg === 'string') return arg;

  if (typeof arg === 'object' && arg !== null && typeof (arg as { id?: unknown }).id === 'string')
    return (arg as { id: string }).id;

  return String(arg);
}

/** The SDK names a `step.fetch()` step `step.fetch: <host>`. Undefined for a bad URL. */
export function fetchStepId(input: unknown): string | undefined {
  try {
    const url = input instanceof Request ? input.url : String(input);

    return `step.fetch: ${new URL(url).hostname}`;
  } catch {
    return undefined;
  }
}

/**
 * The SDK numbers repeated step ids within a run (`work`, `work:1`, `work:2`...; an id
 * already taken is skipped), and memoizes and reports steps under those. Same rules here,
 * per execution, so mocks, `calls` and `state` all use the numbered ids.
 */
export function stepIndexer(): (base: string) => string {
  const taken = new Set<string>();
  const nextIndex = new Map<string, number>();

  return (base) => {
    if (!taken.has(base) && !nextIndex.has(base)) {
      taken.add(base);
      nextIndex.set(base, 1);

      return base;
    }

    let i = nextIndex.get(base) ?? 1;

    while (taken.has(`${base}:${i}`)) i++;

    nextIndex.set(base, i + 1);
    const id = `${base}:${i}`;

    taken.add(id);

    return id;
  };
}
