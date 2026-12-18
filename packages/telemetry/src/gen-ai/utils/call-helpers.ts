import type { Attributes } from '@bunavel/core/internal';
import { bodyText, parseJson } from './body';
import { cutString, isObject, type Json } from './json-fields';

/** Values from a response or request (a model, an id, a finish reason) past this are cut. */
export const MAX_VALUE = 256;

/** Strings and string lists cut to MAX_VALUE: span names and metric series stay bounded. */
export function bounded(attributes: Attributes): Attributes {
  const out: Attributes = {};

  for (const [key, value] of Object.entries(attributes))
    out[key] =
      typeof value === 'string'
        ? cutString(value, MAX_VALUE)
        : Array.isArray(value)
          ? value.slice(0, 128).map((v: unknown) => cutString(String(v), MAX_VALUE))
          : value;

  return out;
}

/** A request body read now, when it can be read without consuming it. */
export function syncBody(init: RequestInit | undefined): Json | undefined {
  if (init?.body == null) return undefined;

  const body = parseJson(bodyText(init.body));

  return isObject(body) ? body : undefined;
}

/**
 * `res` with its body replaced by `body`, otherwise as plain fetch() returns it: status,
 * headers, and what a Response built from a body can't be given (`url`, `redirected`, the
 * body's content type) kept as the original's, on clones too.
 */
export function withBody(res: Response, body: ReadableStream<Uint8Array>): Response {
  const type = res.headers.get('content-type') ?? '';

  const keep = (r: Response): Response => {
    const clone = r.clone.bind(r);
    const blob = r.blob.bind(r);

    return Object.defineProperties(r, {
      url: { value: res.url },
      redirected: { value: res.redirected },
      clone: { value: () => keep(clone() as Response) },
      blob: {
        value: async () => {
          const b = await blob();

          return b.type || !type ? b : new Blob([b], { type });
        },
      },
    });
  };

  return keep(
    new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }),
  );
}
