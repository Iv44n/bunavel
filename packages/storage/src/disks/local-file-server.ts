import { blobResponse, conditionalStatus, fileHeaders } from '@bunavel/http/internal';
import type { LocalSigner } from './local-signer';

/** A stored file as the server sends it. */
export interface ServedFile {
  /** The real path. */
  path: string;
  size: number;
  mtimeMs: number;
  type: string;
  /** Strong: the content's MD5, as `stat()` reports it. */
  etag: string;
}

const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/plain;charset=utf-8', ...headers },
  });

/**
 * Answers a request for a signed LocalDisk URL: 405 for methods other than GET and HEAD, 404
 * for a path that names no key, 403 for a bad or expired signature, 404 for a missing file,
 * else the file. Conditional requests (ETag, Last-Modified) answer 304 or 412, and a single
 * Range answers 206 (or 416); If-Range takes the strong ETag. Range is handled here, not
 * left to Bun, so it also works under `app.handle()`.
 */
export async function serveSigned(
  req: Request,
  signer: LocalSigner,
  find: (key: string) => Promise<ServedFile | undefined>,
): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return text(405, 'Method Not Allowed', { allow: 'GET, HEAD' });

  const read = signer.verify(new URL(req.url));

  if (read === 'not-found') return text(404, 'Not Found');

  if (read === 'forbidden') return text(403, 'Forbidden: invalid signature');

  if (read === 'expired') return text(403, 'Forbidden: the URL has expired');

  const file = await find(read.key).catch(() => undefined);

  if (!file) return text(404, 'Not Found');

  // Validators as static files get them (weak ETag from size and mtime, Last-Modified), with
  // the content's strong ETag instead, so If-Range can resume a download.
  const h = fileHeaders(read.type ?? file.type, file.size, file.mtimeMs);

  h.etag = file.etag;
  h.headers.etag = file.etag;
  // A signed URL is a capability for one holder: shared caches must not keep the body.
  h.headers['cache-control'] = 'private, max-age=0';
  // The type is the one recorded or signed; a browser must not guess another (an upload
  // sniffed as HTML would run as this origin's page).
  h.headers['x-content-type-options'] = 'nosniff';

  if (read.disposition !== undefined) h.headers['content-disposition'] = read.disposition;

  const status = conditionalStatus(req, h);

  if (status !== undefined) return new Response(null, { status, headers: h.headers });

  return blobResponse(req, Bun.file(file.path), file.size, file.etag, h.headers);
}
