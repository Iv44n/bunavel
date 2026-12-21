/** The param a path segment takes, as Bun names it; undefined for a literal segment. */
function paramOf(segment: string, last: boolean): { name: string; rest: boolean } | undefined {
  if (segment.startsWith(':'))
    return { name: segment.slice(segment.lastIndexOf(':') + 1), rest: false };

  if (last && segment.startsWith('*')) return { name: segment.slice(1) || '*', rest: true };

  return undefined;
}

/**
 * A route path with its params filled in and encoded: '/users/:id' + { id: 7 } → '/users/7'. A
 * rest param ('*path') keeps its slashes. Throws when a param is missing.
 */
export function fillPath(path: string, params: Readonly<Record<string, unknown>> = {}): string {
  const segments = path.split('/');

  return segments
    .map((segment, i) => {
      const param = paramOf(segment, i === segments.length - 1);

      if (!param) return segment;

      const value = params[param.name];

      if (value === undefined || value === null)
        throw new TypeError(`bunavel/client: missing path param "${param.name}" for ${path}`);

      const parts = param.rest ? String(value).split('/') : [String(value)];

      // '', '.' and '..' would change which route the URL reaches.
      if (parts.some((part) => part === '' || part === '.' || part === '..'))
        throw new TypeError(
          `bunavel/client: path param "${param.name}" for ${path} can't be "${String(value)}"`,
        );

      return parts.map(encodeURIComponent).join('/');
    })
    .join('/');
}
