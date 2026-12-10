import type { Context } from '@bunavel/http';

type Hasher = Bun.CryptoHasher;

/**
 * The key a store sees: a SHA-256 of the scope, the route (method and path template) and the
 * client's key, so a key used on one route never replays another route's response.
 */
export function storageKey(scope: string, route: string, key: string): string {
  return new Bun.CryptoHasher('sha256')
    .update(`${scope}\u0000${route}\u0000${key}`)
    .digest('base64url');
}

/** The default fingerprint, and whether the body went past `limit` (then the request gets 413). */
export interface Fingerprint {
  value: string;
  oversized: boolean;
}

/**
 * A SHA-256 of the method, the path with its query (as sent: parameter order counts), the
 * scope and the body. The body is read from a clone of the request, so the handler, validation
 * and code reading `ctx.req` directly still get it; it is read in full before the handler
 * runs. JSON is hashed in a canonical form (object keys sorted); forms field by field in order,
 * every value of a repeated field, files by name, type and the SHA-256 of their content;
 * anything else as raw bytes. A body over `limit` bytes isn't read past it.
 */
export async function defaultFingerprint(
  ctx: Context,
  scope: string,
  limit: number,
): Promise<Fingerprint> {
  const url = ctx.req.url;
  const path = url.slice(url.indexOf('/', url.indexOf('//') + 2));
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(`${ctx.req.method}\u0000${path}\u0000${scope}\u0000`);
  const oversized = await hashBody(ctx, hasher, limit);
  return { value: hasher.digest('base64url'), oversized };
}

async function hashBody(ctx: Context, hasher: Hasher, limit: number): Promise<boolean> {
  const h = ctx.req.headers;
  const length = h.get('content-length');
  // (Reading `req.body` would build a stream Bun otherwise skips: the headers say enough.)
  const hasBody =
    ctx.bodyCached ||
    h.has('transfer-encoding') ||
    (length !== null ? length !== '0' : h.has('content-type'));
  if (!hasBody) return false;
  if (length !== null && Number(length) > limit) {
    hasher.update(`oversized:${length}`);
    return true;
  }
  const type = (h.get('content-type') ?? '').toLowerCase();
  const form = type.startsWith('multipart/form-data');
  if (ctx.req.bodyUsed) {
    // Read already, through ctx (a CSRF check reading the form field): use its cached copy.
    if (!ctx.bodyCached) throw new Error('idempotency: the request body was consumed before it');
    if (form || type.startsWith('application/x-www-form-urlencoded'))
      return hashForm(await ctx.formData(), hasher, limit);
    const body = await ctx.readBody();
    hasher.update(typeof body === 'string' ? `s:${body}` : `j:${canonical(body)}`);
    return false;
  }
  const clone = ctx.req.clone();
  const chunked = h.has('transfer-encoding');
  // A declared length passed the limit check, and a body that isn't chunked is in memory
  // already (app.handle()): read it natively in one go. A chunked one is read up to `limit`.
  if (form && !chunked) return hashForm(await clone.formData(), hasher, limit);
  const bytes = chunked
    ? await readLimited(clone.body, limit)
    : new Uint8Array(await clone.arrayBuffer());
  if (bytes === undefined || bytes.byteLength > limit) {
    hasher.update('oversized');
    return true;
  }
  if (form) {
    // A chunked form, within the limit: parsed from the bytes read.
    const parsed = await new Response(bytes, { headers: { 'content-type': type } }).formData();
    return hashForm(parsed, hasher, limit);
  }
  if (type.includes('json')) {
    try {
      hasher.update(`j:${canonical(JSON.parse(new TextDecoder().decode(bytes)))}`);
      return false;
    } catch {
      // Malformed: hashed as bytes (validation answers 400 and releases the key).
    }
  }
  if (type.startsWith('application/x-www-form-urlencoded')) {
    for (const [k, v] of new URLSearchParams(new TextDecoder().decode(bytes)))
      hasher.update(`f:${JSON.stringify(k)}=${JSON.stringify(v)}\u0000`);
    return false;
  }
  hasher.update('b:');
  hasher.update(bytes);
  return false;
}

/** Fields in order (each value of a repeated one), files by name, type and content hash. */
async function hashForm(form: unknown, hasher: Hasher, limit: number): Promise<boolean> {
  let total = 0;
  for (const [k, v] of form as Iterable<[string, string | File]>) {
    if (typeof v === 'string') {
      total += v.length;
      hasher.update(`f:${JSON.stringify(k)}=${JSON.stringify(v)}\u0000`);
      continue;
    }
    total += v.size;
    if (total > limit) {
      hasher.update('oversized');
      return true;
    }
    const content = new Bun.CryptoHasher('sha256');
    for await (const chunk of v.stream()) content.update(chunk);
    const meta = { name: v.name, type: v.type, size: v.size, sha256: content.digest('hex') };
    hasher.update(`file:${JSON.stringify(k)}=${JSON.stringify(meta)}\u0000`);
  }
  return false;
}

/**
 * A clone's bytes, or undefined past `limit`. The clone is one branch of a tee with the
 * request's own body; past the limit it is left as it is, neither read on (that would pull the
 * whole upload into memory) nor cancelled (which stalls the other branch): the request is
 * answered 413 without the handler, and the rest of the upload is never read.
 */
async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | undefined> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    size += r.value.byteLength;
    if (size > limit) return undefined;
    chunks.push(r.value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * A canonical encoding, so two encodings of one value hash the same: JSON with object keys
 * sorted; dates, bytes, maps and sets tagged. Other objects with a prototype of their own
 * throw (their state isn't visible to hash).
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return `{"$bigint":"${value}"}`;
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value instanceof Date) return `{"$date":${JSON.stringify(value.toISOString())}}`;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const view =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return `{"$bytes":"${Buffer.from(view).toString('base64')}"}`;
  }
  if (value instanceof Map) {
    const entries = [...value].map(([k, v]) => `[${canonical(k)},${canonical(v)}]`).sort();
    return `{"$map":[${entries.join(',')}]}`;
  }
  if (value instanceof Set) return `{"$set":[${[...value].map(canonical).sort().join(',')}]}`;
  if (value instanceof Blob) {
    const name = value instanceof File ? value.name : '';
    return `{"$file":${JSON.stringify(name)},"type":${JSON.stringify(value.type)},"size":${value.size}}`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`idempotency: can't fingerprint a ${proto?.constructor?.name ?? 'value'}`);
  const keys = Object.keys(value).sort();
  const parts = keys.map(
    (k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`,
  );
  return `{${parts.join(',')}}`;
}
