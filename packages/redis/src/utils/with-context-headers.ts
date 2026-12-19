import type { Context } from '@bunavel/http';

/** A handler's Response headers with those set on ctx, which the route adds to it. */
export function withContextHeaders(own: Headers, ctx: Context): Headers {
  const extra = ctx._headers;

  if (extra === undefined) return own;

  const all = new Headers(extra);

  for (const [name, v] of own) all.set(name, v);

  return all;
}
