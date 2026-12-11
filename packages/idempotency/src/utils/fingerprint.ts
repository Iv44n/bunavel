import type { Context } from '@bunavel/http';

const decoder = new TextDecoder();
// (Bun.SHA256's one-shot hash is the fastest SHA-256 Bun has for short input.)
const sha256 = (input: string): string => Bun.SHA256.hash(input, 'base64url');

/**
 * The key a store sees: a SHA-256 of the scope, the route (method and path template) and the
 * client's key, so a key used on one route never replays another route's response.
 */
export function storageKey(scope: string, route: string, key: string): string {
  return sha256(`${scope}\u0000${route}\u0000${key}`);
}

/** The default fingerprint, and whether the body went past `limit` (then the request gets 413). */
export interface Fingerprint {
  value: string;
  oversized: boolean;
}

/**
 * A SHA-256 of the method, the path with its query (as sent: parameter order counts), the
 * scope and the body. The body is read from a clone of the request, so code reading `ctx.req`
 * directly still gets it; it is read in full before the handler runs, and a JSON or multipart
 * body parsed here is handed to `ctx.readBody()` / `ctx.formData()`, so validation and the
 * handler don't read it again. JSON is hashed in a canonical form (object keys sorted); forms
 * field by field in order, every value of a repeated field, files by name, type and the
 * SHA-256 of their content; anything else as raw bytes. A body over `limit` bytes isn't read
 * past it.
 */
export async function defaultFingerprint(
  ctx: Context,
  scope: string,
  limit: number,
): Promise<Fingerprint> {
  const url = ctx.req.url;
  const path = url.slice(url.indexOf('/', url.indexOf('//') + 2));

  return hashBody(ctx, `${ctx.req.method}\u0000${path}\u0000${scope}\u0000`, limit);
}

/** `head` then the body, hashed in one call when the body comes down to a string. */
async function hashBody(ctx: Context, head: string, limit: number): Promise<Fingerprint> {
  const h = ctx.req.headers;
  const length = h.get('content-length');
  // (Reading `req.body` would build a stream Bun otherwise skips: the headers say enough.)
  const hasBody =
    ctx.bodyCached ||
    h.has('transfer-encoding') ||
    (length !== null ? length !== '0' : h.has('content-type'));

  if (!hasBody) return { value: sha256(head), oversized: false };

  if (length !== null && Number(length) > limit)
    return { value: sha256(`${head}oversized:${length}`), oversized: true };

  const sent = h.get('content-type') ?? '';
  const type = sent.toLowerCase();
  const form = type.startsWith('multipart/form-data');

  if (ctx.req.bodyUsed) {
    // Read already, through ctx (a CSRF check reading the form field): use its cached copy.
    if (!ctx.bodyCached) throw new Error('idempotency: the request body was consumed before it');

    if (form || type.startsWith('application/x-www-form-urlencoded'))
      return hashForm(await ctx.formData(), head, limit);

    const body = await ctx.readBody();
    const part = typeof body === 'string' ? `s:${body}` : `j:${canonical(body)}`;

    return { value: sha256(head + part), oversized: false };
  }

  const clone = ctx.req.clone();
  const chunked = h.has('transfer-encoding');

  // A declared length passed the limit check, and a body that isn't chunked is in memory
  // already (app.handle()): read it natively in one go. A chunked one is read up to `limit`.
  if (form && !chunked) return hashForm(shared(ctx, await clone.formData()), head, limit);

  const bytes = chunked ? await readLimited(clone.body, limit) : await clone.bytes();

  if (bytes === undefined || bytes.byteLength > limit)
    return { value: sha256(`${head}oversized`), oversized: true };

  if (form) {
    // A chunked form, within the limit: parsed from the bytes read.
    const parsed = await new Response(bytes, { headers: { 'content-type': sent } }).formData();

    return hashForm(shared(ctx, parsed), head, limit);
  }

  if (type.includes('json')) {
    let value: unknown;

    try {
      value = JSON.parse(decoder.decode(bytes));
    } catch {
      // Malformed: hashed as bytes (validation answers 400 and releases the key).
      return hashBytes(head, bytes);
    }

    // ctx.readBody() parses JSON by the type as sent: when it would, it gets this value.
    if (sent.includes('json')) ctx._shareBody({ value });

    return { value: sha256(`${head}j:${canonical(value)}`), oversized: false };
  }

  if (type.startsWith('application/x-www-form-urlencoded')) {
    let part = head;

    for (const [k, v] of new URLSearchParams(decoder.decode(bytes)))
      part += `f:${JSON.stringify(k)}=${JSON.stringify(v)}\u0000`;

    return { value: sha256(part), oversized: false };
  }

  return hashBytes(head, bytes);
}

/** Hands a multipart body parsed here to ctx.formData() (and readBody()). */
function shared(ctx: Context, form: Awaited<ReturnType<Context['formData']>>): unknown {
  ctx._shareBody(undefined, form);

  return form;
}

function hashBytes(head: string, bytes: Uint8Array): Fingerprint {
  const hasher = new Bun.CryptoHasher('sha256');

  hasher.update(`${head}b:`);
  hasher.update(bytes);

  return { value: hasher.digest('base64url'), oversized: false };
}

/** Fields in order (each value of a repeated one), files by name, type and content hash. */
async function hashForm(form: unknown, head: string, limit: number): Promise<Fingerprint> {
  const hasher = new Bun.CryptoHasher('sha256');

  hasher.update(head);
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

      return { value: hasher.digest('base64url'), oversized: true };
    }

    const content = new Bun.CryptoHasher('sha256');

    for await (const chunk of v.stream()) content.update(chunk);

    const meta = { name: v.name, type: v.type, size: v.size, sha256: content.digest('hex') };

    hasher.update(`file:${JSON.stringify(k)}=${JSON.stringify(meta)}\u0000`);
  }

  return { value: hasher.digest('base64url'), oversized: false };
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

  if (Array.isArray(value)) {
    let out = '[';

    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ',';

      const v: unknown = value[i];

      // A hole stays empty (as Array.prototype.map and join leave it).
      if (v !== undefined || i in value) out += canonical(v);
    }

    return `${out}]`;
  }

  const proto = Object.getPrototypeOf(value);

  if (proto === Object.prototype || proto === null) {
    const keys = Object.keys(value);

    if (keys.length > 1) keys.sort();

    let out = '{';

    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;

      if (i > 0) out += ',';

      out += `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`;
    }

    return `${out}}`;
  }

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

  throw new TypeError(`idempotency: can't fingerprint a ${proto?.constructor?.name ?? 'value'}`);
}
