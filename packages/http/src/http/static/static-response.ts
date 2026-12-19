import { parseRange } from './parse-range';

/** Validators and headers for one file, computed once per lookup. @internal */
export interface FileHeaders {
  etag: string;
  /** Last-Modified as a time (whole seconds), undefined for embedded files. */
  modified: number | undefined;
  headers: Record<string, string>;
}

/** The weak ETag of a file on disk: `W/"<size>-<mtime>"`, both in hex. @internal */
export function weakEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
}

/**
 * The response headers for a file: Content-Type from the requested name, revalidation on
 * every use (like serve-static's max-age=0, so a deploy is seen at once), a weak ETag and
 * Last-Modified. An embedded file passes its content-hash ETag and gets no Last-Modified
 * (its mtime is always 0).
 * @internal
 */
export function fileHeaders(
  type: string,
  size: number,
  mtimeMs: number,
  strongEtag?: string,
): FileHeaders {
  const etag = strongEtag ?? weakEtag(size, mtimeMs);
  const headers: Record<string, string> = {
    'cache-control': 'public, max-age=0',
    'content-type': type,
    etag,
  };
  let modified: number | undefined;

  if (strongEtag === undefined) {
    modified = Math.floor(mtimeMs / 1000) * 1000;
    headers['last-modified'] = new Date(modified).toUTCString();
  }

  return { etag, modified, headers };
}

/** `W/"x"` and `"x"` compare equal (RFC 9110 13.1.2, weak comparison). */
const opaque = (tag: string) => (tag.startsWith('W/') ? tag.slice(2) : tag);

/**
 * The status a conditional request gets before any body: 412, 304, or undefined to serve
 * it. Matches what Bun does for the files it serves natively, so both paths answer alike:
 * If-Match passes only for `*` or an exact strong match (so never for a weak ETag);
 * without If-Match, If-Unmodified-Since gives a 412 when the file changed after that date;
 * If-None-Match takes a list or `*`, compared weakly, and when present If-Modified-Since
 * is not consulted; If-Modified-Since gives a 304 when the file is no newer.
 * @internal
 */
export function conditionalStatus(req: Request, h: FileHeaders): 304 | 412 | undefined {
  const ifMatch = req.headers.get('if-match');

  if (ifMatch !== null) {
    const ok = ifMatch.split(',').some((t) => {
      const tag = t.trim();

      return tag === '*' || (!tag.startsWith('W/') && !h.etag.startsWith('W/') && tag === h.etag);
    });

    if (!ok) return 412;
  } else if (h.modified !== undefined) {
    const since = Date.parse(req.headers.get('if-unmodified-since') ?? '');

    if (since < h.modified) return 412;
  }

  const ifNoneMatch = req.headers.get('if-none-match');

  if (ifNoneMatch !== null) {
    const etag = opaque(h.etag);
    const hit = ifNoneMatch.split(',').some((t) => {
      const tag = t.trim();

      return tag === '*' || opaque(tag) === etag;
    });

    return hit ? 304 : undefined;
  }

  if (h.modified === undefined) return undefined;

  const ifModifiedSince = req.headers.get('if-modified-since');

  return ifModifiedSince !== null && Date.parse(ifModifiedSince) >= h.modified ? 304 : undefined;
}

/**
 * A Blob's body with Range handled here: a 206 with a slice, a 416, or the whole Blob. Bun
 * answers Range requests itself for files served from disk, but an embedded file is an
 * in-memory Blob that it serves whole, and under `app.handle()` there is no server to do it.
 * A 206 whose Content-Range is set here is sent as given (Bun does not apply the request's
 * Range a second time to a file slice; probed on Bun 1.5, not documented).
 * Used for embedded files and by `@bunavel/storage` for signed local-disk URLs.
 * @internal
 */
export function blobResponse(
  req: Request,
  blob: Blob,
  size: number,
  etag: string,
  base: Record<string, string>,
): Response {
  const headers: Record<string, string> = { ...base, 'accept-ranges': 'bytes' };
  // If-Range: the range only applies while the client's copy is current. Only an exact
  // (strong) ETag qualifies; a date never does (embedded files send no Last-Modified).
  const ifRange = req.headers.get('if-range');
  const range =
    req.method === 'GET' && (ifRange === null || ifRange.trim() === etag)
      ? parseRange(req.headers.get('range'), size)
      : undefined;

  if (range === undefined) return new Response(blob, { headers });

  if (range === 'unsatisfiable') {
    headers['content-range'] = `bytes */${size}`;

    return new Response(null, { status: 416, headers });
  }

  const [start, end] = range;

  headers['content-range'] = `bytes ${start}-${end}/${size}`;

  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

/** A content hash of a stream, for embedded files' strong ETags. @internal */
export async function hashStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');

  for await (const chunk of stream) hasher.update(chunk);

  return hasher.digest('hex').slice(0, 32);
}
