import type { RouteTarget } from '../http/middleware/middleware.interface';

export function describeTarget(t: RouteTarget): string {
  if (typeof t === 'function') return t.name;

  if (typeof t === 'string') return `'${t}'`;

  return `{ path: '${t.path}'${t.method ? `, method: '${t.method}'` : ''}${t.version ? `, version: '${t.version}'` : ''} }`;
}
