/** What a Response can be built from. @internal */
export type Body = ConstructorParameters<typeof Response>[0];

/** Adds `field` (default `Accept-Encoding`) to a Vary header, unless it's there already or Vary is `*`. @internal */
export function addVary(headers: Headers, field = 'Accept-Encoding'): void {
  const vary = headers.get('vary');

  // `*` (the response varies on more than headers) replaces any list.
  if (vary === null || vary.trim() === '' || field === '*') return headers.set('vary', field);

  const lower = field.toLowerCase();

  for (const part of vary.split(',')) {
    const name = part.trim().toLowerCase();

    if (name === '*' || name === lower) return;
  }

  headers.set('vary', `${vary}, ${field}`);
}

/**
 * `res` with `edit` applied to its headers: in place, or on a copy when its headers are
 * immutable (a Response from fetch()). A `body` (the original, already read) makes a copy.
 * @internal
 */
export function withHeaders(
  res: Response,
  body: Body | undefined,
  edit: (headers: Headers) => void,
): Response {
  if (body === undefined) {
    try {
      edit(res.headers);

      return res;
    } catch {
      body = res.body ?? undefined;
    }
  }

  const headers = new Headers(res.headers);

  edit(headers);

  return new Response(body ?? null, { status: res.status, statusText: res.statusText, headers });
}
