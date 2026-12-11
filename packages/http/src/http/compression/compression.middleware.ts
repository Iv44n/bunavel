import type { Context } from '../context';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { markNativeStatic } from '../middleware/native-static';
import { staticFiles } from '../static/static-file-tag';
import { compressedStream, readBody } from './body';
import { compressible } from './compressible';
import { compressAsync, compressSync, levelsOf, streamCompressor } from './encoders';
import type { CompressionOptions, Encoding } from './interfaces/compression-options.interface';
import { negotiator } from './negotiate';
import { compressionSkipped } from './skip-compression';
import { StaticCompression } from './static-compression';
import { addVary, type Body, withHeaders } from './vary';

const ENCODINGS: readonly Encoding[] = ['zstd', 'br', 'gzip', 'deflate'];

/**
 * Middleware that compresses responses with zstd, Brotli or gzip, as the client's
 * Accept-Encoding allows. Bodies Bun holds in memory are compressed in one call (on a worker
 * thread past `syncLimit`); streams are compressed as they arrive and flushed whenever the
 * source goes quiet, so SSE and other live streams stay live. Static files use precompressed
 * siblings (`app.js.br`) or are compressed once and cached.
 *
 *   app.useCompression(); // or app.use(compression({ threshold: 2048 }))
 *
 * Skipped: bodies under `threshold`, types the filter refuses, HEAD requests, statuses without
 * a body (204, 304), partial content and Range requests, responses that already have a
 * Content-Encoding, and `Cache-Control: no-transform`. Compressible responses get
 * `Vary: Accept-Encoding`; compressed ones lose Content-Length and get a weak ETag.
 */
export function compression(options: CompressionOptions = {}): MiddlewareFunction {
  const where = 'compression()';
  const offered = options.encodings ?? ['zstd', 'br', 'gzip'];

  if (offered.length === 0 || offered.some((e) => !ENCODINGS.includes(e)))
    throw new Error(`${where}: encodings must be some of ${ENCODINGS.join(', ')}`);

  const threshold = checkSize(options.threshold, 1024, 'threshold');
  const syncLimit = checkSize(options.syncLimit, 8 * 1024, 'syncLimit');
  const negotiate = negotiator(offered);
  const filter = options.filter ?? compressible;
  const levels = levelsOf(options.quality, 'fast', where);
  const sse = options.sse ?? true;
  const st = options.static === undefined || options.static === true ? {} : options.static;
  const statics =
    st === false
      ? undefined
      : new StaticCompression({
          precompressed: st.precompressed ?? true,
          cache: st.cache ?? true,
          cacheSize: checkSize(st.cacheSize, 32 * 1024 * 1024, 'static.cacheSize'),
          maxFileSize: checkSize(st.maxFileSize, 4 * 1024 * 1024, 'static.maxFileSize'),
          levels: levelsOf(st.quality, 'small', `${where} static.quality`),
        });

  // Static-file responses carry their file from now on (see staticFiles).
  staticFiles.on = true;

  const compressed = (res: Response, enc: Encoding, body: Body): Response => {
    const headers = new Headers(res.headers);

    headers.delete('content-length');
    headers.set('content-encoding', enc);
    addVary(headers);
    const etag = headers.get('etag');

    // Another representation of the same resource: no longer byte-identical.
    if (etag !== null && !etag.startsWith('W/')) headers.set('etag', `W/${etag}`);

    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  };

  const generic = async (res: Response, enc: Encoding): Promise<Response> => {
    const body = await readBody(res.body!);

    if (!body.whole)
      return compressed(res, enc, compressedStream(body, streamCompressor(enc, levels[enc])));

    const bytes = body.bytes;

    // Small: send it as it was (the body has been read, so it's a new Response).
    if (bytes.byteLength < threshold) return withHeaders(res, bytes, addVary);

    const level = levels[enc];

    return compressed(
      res,
      enc,
      bytes.byteLength <= syncLimit
        ? compressSync(enc, bytes, level)
        : await compressAsync(enc, bytes, level),
    );
  };

  const apply = (
    ctx: Context,
    res: Response,
    accepted: Encoding[],
  ): Response | Promise<Response> => {
    // A taken-over request (a WebSocket upgrade) has no response.
    if (!(res instanceof Response)) return res;

    const type = res.headers.get('content-type');

    if (type === null || !filter(type, ctx)) return res;

    if (!sse && type.startsWith('text/event-stream')) return res;

    const file = staticFiles.of.get(res);

    // { static: false }: static files stay as they are, as Bun serves them natively.
    if (file !== undefined && statics === undefined) return res;

    const status = res.status;

    if (
      accepted.length === 0 ||
      ctx.req.method === 'HEAD' ||
      compressionSkipped(ctx) ||
      status < 200 ||
      status === 204 ||
      status === 205 ||
      status === 206 ||
      status === 304 ||
      ctx.req.headers.has('range') ||
      res.headers.has('content-range') ||
      (res.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
      /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(res.headers.get('cache-control') ?? '')
    ) {
      return withHeaders(res, undefined, addVary);
    }

    const enc = accepted[0]!;

    // (A file's body isn't touched: Bun sends an untouched file with sendfile.)
    if (file === undefined)
      return res.body === null ? withHeaders(res, undefined, addVary) : generic(res, enc);

    if (file.size < threshold) return withHeaders(res, undefined, addVary);

    // A precompressed or cached body, else this request's own compression (the cache fills
    // in the background).
    const hit = statics!.encoded(file, accepted);

    return hit ? compressed(res, hit.encoding, hit.body) : generic(res, enc);
  };

  const middleware: MiddlewareFunction = (ctx, next) => {
    const accepted = negotiate(ctx.req.headers.get('accept-encoding'));
    const res = next();

    return res instanceof Promise
      ? res.then((r) => apply(ctx, r, accepted))
      : apply(ctx, res, accepted);
  };

  Object.defineProperty(middleware, 'name', { value: 'compression' });

  // Leaving static files alone, it does nothing Bun's native serving would miss.
  return statics === undefined ? markNativeStatic(middleware, { headers: {} }) : middleware;
}

function checkSize(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;

  if (typeof value !== 'number' || !(value >= 0) || !Number.isFinite(value))
    throw new Error(`compression(): ${name} must be a number of bytes >= 0`);

  return value;
}
