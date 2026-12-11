/**
 * A predicate over URL paths: exact entries, `prefix/*` entries (the prefix itself and
 * anything under it) and RegExps. Plain loops: it runs on every request's access line.
 */
export function pathMatcher(entries: Array<string | RegExp>): (path: string) => boolean {
  const exact: string[] = [];
  const prefixes: string[] = [];
  const patterns: RegExp[] = [];

  for (const e of entries) {
    if (e instanceof RegExp) patterns.push(e);
    else if (e.endsWith('/*')) {
      const base = e.slice(0, -2);

      exact.push(base);
      prefixes.push(`${base}/`);
    } else exact.push(e);
  }

  return (path) => {
    // A few entries: comparing beats hashing a path string made fresh for each request.
    for (let i = 0; i < exact.length; i++) if (path === exact[i]) return true;

    for (let i = 0; i < prefixes.length; i++) if (path.startsWith(prefixes[i]!)) return true;

    for (let i = 0; i < patterns.length; i++) if (patterns[i]!.test(path)) return true;

    return false;
  };
}
